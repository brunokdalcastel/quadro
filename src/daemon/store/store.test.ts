import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { currentVersion, MIGRATIONS, migrate } from './migrations.js';
import { openDb } from './db.js';
import { createStore } from './index.js';
import { nextFreeNumber } from './repos/panesRepo.js';
import { capText, createTranscriptRepo } from './repos/transcriptRepo.js';

const rect = { x: 0, y: 0, w: 100, h: 80 };

function mem() {
  const db = openDb(':memory:');
  return { db, store: createStore(db) };
}

describe('migrations', () => {
  it('apply on an empty db and are idempotent', () => {
    const db = new DatabaseSync(':memory:');
    expect(migrate(db)).toBe(MIGRATIONS.length);
    expect(migrate(db)).toBe(MIGRATIONS.length);
    expect(currentVersion(db)).toBe(MIGRATIONS.length);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
    for (const t of ['projects', 'panes', 'groups', 'notes', 'transcript', 'settings']) expect(tables).toContain(t);
  });

  it('v2 adds hidden panes to an existing v1 database without touching its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('BEGIN');
    db.exec(MIGRATIONS[0] as string);
    db.exec('PRAGMA user_version = 1');
    db.exec('COMMIT');
    db.exec(`INSERT INTO projects VALUES ('p', 'C:/x', 'x', 1, 1, '{"x":0,"y":0,"zoom":1}')`);
    db.exec(`INSERT INTO panes (id, project_id, kind, title, number, rect, created_at, config) VALUES ('a', 'p', 'note', 'n', 1, '{"x":0,"y":0,"w":1,"h":1}', 1, '{}')`);
    expect(migrate(db)).toBe(MIGRATIONS.length);
    const store = createStore(db);
    const pane = store.panes.get('a');
    expect(pane?.title).toBe('n');
    expect(pane?.hidden).toBeUndefined();
  });

  it('v3 turns `ask` agents and coordinator defaults into `auto`, leaving other modes alone', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('BEGIN');
    db.exec(MIGRATIONS[0] as string);
    db.exec(MIGRATIONS[1] as string);
    db.exec('PRAGMA user_version = 2');
    db.exec('COMMIT');
    db.exec(`INSERT INTO projects VALUES ('p', 'C:/x', 'x', 1, 1, '{"x":0,"y":0,"zoom":1}')`);
    const r = '{"x":0,"y":0,"w":1,"h":1}';
    db.exec(`INSERT INTO panes (id, project_id, kind, title, number, rect, created_at, config) VALUES
      ('a', 'p', 'agent', 'a', 1, '${r}', 1, '{"agent":"claude","role":"solo","permissionMode":"ask"}'),
      ('b', 'p', 'agent', 'b', 2, '${r}', 1, '{"agent":"codex","role":"solo","permissionMode":"bypass"}')`);
    db.exec(`INSERT INTO settings VALUES ('coordinator.defaults', '{"agent":"claude","permissionMode":"ask"}')`);
    migrate(db);
    const store = createStore(db);
    const mode = (id: string) => (store.panes.get(id) as { config: { permissionMode: string } }).config.permissionMode;
    expect(mode('a')).toBe('auto');
    expect(mode('b')).toBe('bypass');
    expect(store.settings.get<{ permissionMode: string }>('coordinator.defaults')?.permissionMode).toBe('auto');
  });

  it('refuses a database from a newer build', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    expect(() => migrate(db)).toThrow(/newer/);
  });
});

describe('nextFreeNumber', () => {
  it('returns the smallest free integer >= 1', () => {
    expect(nextFreeNumber([])).toBe(1);
    expect(nextFreeNumber([1, 2, 3])).toBe(4);
    expect(nextFreeNumber([1, 3])).toBe(2);
    expect(nextFreeNumber([2, 3])).toBe(1);
  });
});

describe('projects repo', () => {
  it('opens, re-opens by path (case-insensitive), closes and lists', () => {
    const { store } = mem();
    const a = store.projects.open('C:\\work\\Alpha', 100);
    expect(a.name).toBe('Alpha');
    expect(a.isOpen).toBe(true);
    expect(a.viewport).toEqual({ x: 0, y: 0, zoom: 1 });

    store.projects.close(a.id);
    expect(store.projects.listOpen()).toHaveLength(0);

    const again = store.projects.open('c:\\work\\alpha', 200);
    expect(again.id).toBe(a.id);
    expect(again.isOpen).toBe(true);
    expect(store.projects.recent()).toHaveLength(1);
  });

  it('persists the viewport', () => {
    const { store } = mem();
    const p = store.projects.open('C:\\p');
    store.projects.setViewport(p.id, { x: 5, y: -3, zoom: 2 });
    expect(store.projects.get(p.id)?.viewport).toEqual({ x: 5, y: -3, zoom: 2 });
  });
});

describe('panes repo', () => {
  it('numbers panes with the smallest free integer and reuses freed numbers', () => {
    const { store } = mem();
    const p = store.projects.open('C:\\p');
    const mk = () => store.panes.create({ projectId: p.id, kind: 'note', rect, config: {} });
    const [a, b, c] = [mk(), mk(), mk()];
    expect([a.number, b.number, c.number]).toEqual([1, 2, 3]);
    expect(a.title).toBe('note 1');
    store.panes.delete(b.id);
    expect(mk().number).toBe(2);
  });

  it('keeps numbering independent per project', () => {
    const { store } = mem();
    const p1 = store.projects.open('C:\\p1');
    const p2 = store.projects.open('C:\\p2');
    store.panes.create({ projectId: p1.id, kind: 'label', rect, config: {} });
    expect(store.panes.create({ projectId: p2.id, kind: 'label', rect, config: {} }).number).toBe(1);
  });

  it('round-trips typed config and updates fields', () => {
    const { store } = mem();
    const p = store.projects.open('C:\\p');
    const t = store.panes.create({
      projectId: p.id,
      kind: 'terminal',
      title: 'sh',
      rect,
      config: { shell: 'pwsh', cwd: 'C:\\p' },
    });
    expect(t.kind).toBe('terminal');
    const moved = store.panes.update(t.id, { rect: { x: 10, y: 20, w: 300, h: 200 }, title: 'renamed' });
    expect(moved?.rect.x).toBe(10);
    expect(moved?.title).toBe('renamed');
    expect(store.panes.get('nope')).toBeUndefined();
  });

  it('cascades deletes from the project and nulls group membership', () => {
    const { store } = mem();
    const p = store.projects.open('C:\\p');
    const g = store.groups.create(p.id, 'G', rect);
    const pane = store.panes.create({ projectId: p.id, kind: 'note', rect, groupId: g.id, config: {} });
    expect(pane.groupId).toBe(g.id);
    store.groups.delete(g.id);
    expect(store.panes.get(pane.id)?.groupId).toBeUndefined();
  });
});

describe('groups and notes repos', () => {
  it('CRUD for groups', () => {
    const { store } = mem();
    const p = store.projects.open('C:\\p');
    const g = store.groups.create(p.id, 'A', rect);
    expect(store.groups.update(g.id, { title: 'B' })?.title).toBe('B');
    expect(store.groups.listByProject(p.id)).toHaveLength(1);
    expect(store.groups.delete(g.id)).toBe(true);
    expect(store.groups.get(g.id)).toBeUndefined();
  });

  it('notes default to empty and upsert', () => {
    const { store } = mem();
    const p = store.projects.open('C:\\p');
    const pane = store.panes.create({ projectId: p.id, kind: 'note', rect, config: {} });
    expect(store.notes.get(pane.id)).toEqual({ body: '', updatedAt: 0 });
    store.notes.save(pane.id, 'one', 1);
    store.notes.save(pane.id, 'two', 2);
    expect(store.notes.get(pane.id)).toEqual({ body: 'two', updatedAt: 2 });
  });
});

describe('transcript repo', () => {
  function setup(max: number) {
    const { db, store } = mem();
    const p = store.projects.open('C:\\p');
    const pane = store.panes.create({ projectId: p.id, kind: 'note', rect, config: {} });
    return { repo: createTranscriptRepo(db, max), paneId: pane.id };
  }

  it('listBefore returns the newest page before a cursor, ascending', () => {
    const { repo, paneId } = setup(50);
    repo.append(paneId, Array.from({ length: 10 }, (_, i) => ({ kind: 'm', text: `i${i}` })));
    expect(repo.listBefore(paneId, undefined, 3).map((i) => i.text)).toEqual(['i7', 'i8', 'i9']);
    const older = repo.listBefore(paneId, 8, 3); // seq 5..7
    expect(older.map((i) => i.seq)).toEqual([5, 6, 7]);
    expect(repo.listBefore(paneId, 1, 3)).toEqual([]);
  });

  it('keeps only the last N items and keeps seq monotonic', () => {
    const { repo, paneId } = setup(5);
    repo.append(paneId, Array.from({ length: 4 }, (_, i) => ({ kind: 'm', text: `a${i}` })));
    repo.append(paneId, Array.from({ length: 4 }, (_, i) => ({ kind: 'm', text: `b${i}` })));
    expect(repo.count(paneId)).toBe(5);
    expect(repo.list(paneId).map((i) => i.text)).toEqual(['a3', 'b0', 'b1', 'b2', 'b3']);
    expect(repo.list(paneId, 6).map((i) => i.seq)).toEqual([7, 8]);
  });

  it('keeps only the tail of a single oversized batch', () => {
    const { repo, paneId } = setup(3);
    repo.append(paneId, Array.from({ length: 10 }, (_, i) => ({ kind: 'm', text: String(i) })));
    expect(repo.list(paneId).map((i) => i.text)).toEqual(['7', '8', '9']);
  });

  it('caps each item text by bytes without splitting characters', () => {
    expect(capText('abcdef', 3)).toBe('abc');
    expect(capText('ééé', 3)).toBe('é');
    expect(capText('short', 100)).toBe('short');
  });

  it('bounds list() by limit', () => {
    const { repo, paneId } = setup(50);
    repo.append(paneId, Array.from({ length: 20 }, (_, i) => ({ kind: 'm', text: String(i) })));
    expect(repo.list(paneId, 0, 5)).toHaveLength(5);
  });
});

describe('settings repo', () => {
  it('stores JSON values', () => {
    const { store } = mem();
    expect(store.settings.get('k')).toBeUndefined();
    store.settings.set('k', { a: [1, 2] });
    store.settings.set('k', { a: [3] });
    expect(store.settings.get('k')).toEqual({ a: [3] });
    store.settings.delete('k');
    expect(store.settings.get('k')).toBeUndefined();
  });
});
