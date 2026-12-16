import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ConnectorInputSchema } from '../../../shared/connectors.js';
import type { Logger } from '../../log.js';
import { openDb } from '../db.js';
import { createStore } from '../index.js';
import { MIGRATIONS, migrate } from '../migrations.js';
import { ConnectorNameTakenError, createConnectorsRepo, mergeDefaultPolicies } from './connectorsRepo.js';

function fields(name: string, extra: Record<string, unknown> = {}) {
  const { secrets: _s, ...rest } = ConnectorInputSchema.parse({ name, command: 'npx', args: ['-y', `${name}@1.0.0`], ...extra });
  return rest;
}

function setup() {
  const warnings: string[] = [];
  const log: Logger = { info() {}, warn: (m) => warnings.push(m), error() {} };
  const db = openDb(':memory:');
  db.exec(`INSERT INTO projects VALUES ('p1', 'C:/a', 'a', 1, 1, '{"x":0,"y":0,"zoom":1}'), ('p2', 'C:/b', 'b', 1, 1, '{"x":0,"y":0,"zoom":1}')`);
  return { db, repo: createConnectorsRepo(db, log), warnings };
}

describe('connectorsRepo', () => {
  it('inserts, reads by id and name, lists by name, updates and deletes', () => {
    const { repo } = setup();
    const b = repo.insert(fields('beta', { description: 'B' }), 10);
    const a = repo.insert(fields('alpha'), 11);
    expect(b.id).toMatch(/^con_/);
    expect(repo.get(b.id)).toEqual(b);
    expect(repo.getByName('alpha')?.id).toBe(a.id);
    expect(repo.list().map((c) => c.name)).toEqual(['alpha', 'beta']);

    const u = repo.update(b.id, { description: 'Beta server', idleMinutes: 9 }, 20);
    expect(u).toMatchObject({ id: b.id, name: 'beta', description: 'Beta server', idleMinutes: 9, createdAt: 10, updatedAt: 20 });
    expect(repo.get(b.id)).toEqual(u);
    expect(repo.update('nope', { description: 'x' }, 1)).toBeUndefined();

    expect(repo.delete(a.id)).toBe(true);
    expect(repo.delete(a.id)).toBe(false);
    expect(repo.list().map((c) => c.name)).toEqual(['beta']);
  });

  it('keeps names unique, also on rename', () => {
    const { repo } = setup();
    repo.insert(fields('one'), 1);
    const two = repo.insert(fields('two'), 1);
    expect(() => repo.insert(fields('one'), 2)).toThrow(ConnectorNameTakenError);
    expect(() => repo.update(two.id, { name: 'one' }, 2)).toThrow(ConnectorNameTakenError);
    expect(repo.update(two.id, { name: 'three' }, 2)?.name).toBe('three');
  });

  it('refuses invalid data on write', () => {
    const { repo } = setup();
    const c = repo.insert(fields('ok'), 1);
    expect(() => repo.update(c.id, { name: 'Bad Name' }, 2)).toThrow();
    expect(repo.get(c.id)?.name).toBe('ok');
  });

  it('caches tools with default policies and never overrides existing ones', () => {
    const { repo } = setup();
    const c = repo.insert(fields('gh'), 1);
    repo.setToolPolicy(c.id, 'write', { policy: 'block', explicit: true }, 2);
    const tools = [
      { name: 'read', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
      { name: 'write', inputSchema: { type: 'object' } },
      { name: 'other', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
    ];
    const after = repo.setToolsCache(c.id, tools, 3);
    expect(after?.toolsCache).toEqual(tools);
    expect(after?.toolPolicies).toEqual({
      read: { policy: 'allow', explicit: false },
      write: { policy: 'block', explicit: true },
      other: { policy: 'ask', explicit: false },
    });
    // a later edit of the command keeps cache and policies
    expect(repo.update(c.id, { args: ['-y', 'gh@2.0.0'] }, 4)?.toolPolicies['write']).toEqual({ policy: 'block', explicit: true });
  });

  it('stores secrets as blobs and drops them with the connector', () => {
    const { db, repo } = setup();
    const c = repo.insert(fields('gh', { secretNames: ['TOKEN', 'OTHER'] }), 1);
    repo.secrets.setCipher(c.id, 'TOKEN', Buffer.from([1, 2, 3]));
    repo.secrets.setCipher(c.id, 'OTHER', Buffer.from([9]));
    repo.secrets.setCipher(c.id, 'TOKEN', Buffer.from([4, 5]));
    expect(repo.secrets.listSecretNames(c.id)).toEqual(['OTHER', 'TOKEN']);
    expect(repo.secrets.ciphers(c.id)).toEqual([
      { name: 'OTHER', cipher: Buffer.from([9]) },
      { name: 'TOKEN', cipher: Buffer.from([4, 5]) },
    ]);
    expect(repo.secrets.deleteSecret(c.id, 'OTHER')).toBe(true);
    expect(repo.secrets.deleteSecret(c.id, 'OTHER')).toBe(false);
    // the catalog JSON never holds a secret value
    const row = db.prepare('SELECT data FROM connectors WHERE id = ?').get(c.id) as { data: string };
    expect(row.data).not.toContain('secrets');
    repo.delete(c.id);
    expect((db.prepare('SELECT COUNT(*) AS n FROM connector_secrets').get() as { n: number }).n).toBe(0);
  });

  it('enables connectors per project and cascades on delete', () => {
    const { db, repo } = setup();
    const z = repo.insert(fields('zeta'), 1);
    const a = repo.insert(fields('alpha'), 1);
    repo.projects.setEnabled('p1', z.id, true);
    repo.projects.setEnabled('p1', a.id, true);
    repo.projects.setEnabled('p1', a.id, true);
    repo.projects.setEnabled('p2', z.id, true);
    expect(repo.projects.enabledFor('p1')).toEqual([a.id, z.id]);
    expect(repo.projects.enabledFor('p2')).toEqual([z.id]);
    expect(repo.projects.enabledFor('p3')).toEqual([]);
    repo.projects.setEnabled('p1', a.id, false);
    expect(repo.projects.enabledFor('p1')).toEqual([z.id]);
    expect(() => repo.projects.setEnabled('p1', 'con_missing', true)).toThrow();
    repo.delete(z.id);
    expect(repo.projects.enabledFor('p1')).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM project_connectors').get() as { n: number }).n).toBe(0);
  });

  it('skips a row whose JSON is broken or invalid, with a warning', () => {
    const { db, repo, warnings } = setup();
    const ok = repo.insert(fields('ok'), 1);
    db.exec(`INSERT INTO connectors VALUES ('con_bad1', 'bad1', 'not json', 1, 1), ('con_bad2', 'bad2', '{"command":""}', 1, 1)`);
    expect(repo.list().map((c) => c.id)).toEqual([ok.id]);
    expect(repo.get('con_bad1')).toBeUndefined();
    expect(warnings).toContain('connector row skipped: invalid data');
  });

  it('is part of the store', () => {
    const store = createStore(openDb(':memory:'));
    expect(store.connectors.list()).toEqual([]);
  });
});

describe('mergeDefaultPolicies', () => {
  it('adds only missing tools', () => {
    expect(mergeDefaultPolicies({ a: { policy: 'block', explicit: true } }, [{ name: 'a', inputSchema: {}, annotations: { readOnlyHint: true } }, { name: 'b', inputSchema: {} }])).toEqual({
      a: { policy: 'block', explicit: true },
      b: { policy: 'ask', explicit: false },
    });
  });
});

describe('migration v6 (connectors)', () => {
  it('upgrades a 0.10.2 (v5) database without touching its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('BEGIN');
    for (const m of MIGRATIONS.slice(0, 5)) db.exec(m as string);
    db.exec('PRAGMA user_version = 5');
    db.exec('COMMIT');
    db.exec(`INSERT INTO projects VALUES ('p', 'C:/x', 'x', 1, 1, '{"x":0,"y":0,"zoom":1}')`);
    expect(MIGRATIONS.length).toBe(6);
    expect(migrate(db)).toBe(6);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
    for (const t of ['connectors', 'connector_secrets', 'project_connectors']) expect(tables).toContain(t);
    expect(createStore(db).projects.get('p')?.name).toBe('x');
  });
});
