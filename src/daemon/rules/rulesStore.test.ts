import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../store/index.js';
import { openDb } from '../store/db.js';
import { inGitRepo, projectRulesKey, readProjectRules, RULES_MAX_BYTES, RULES_REL, RulesService, draftKey } from './rulesStore.js';

const write = (root: string, text: string): void => {
  mkdirSync(join(root, '.quadro'), { recursive: true });
  writeFileSync(join(root, RULES_REL), text);
};

describe('readProjectRules', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'quadro-rules-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('no file', () => {
    expect(readProjectRules(dir)).toEqual({ exists: false });
  });
  it('valid file', () => {
    write(dir, JSON.stringify({ version: 1, retryCap: 5 }));
    expect(readProjectRules(dir)).toEqual({ exists: true, file: { version: 1, retryCap: 5 } });
  });
  it('invalid JSON becomes a message, never a throw', () => {
    write(dir, '{nope');
    const r = readProjectRules(dir);
    expect(r.exists).toBe(true);
    expect(r.file).toBeUndefined();
    expect(r.error).toMatch(/JSON inválido/);
  });
  it('invalid schema names the field', () => {
    write(dir, JSON.stringify({ version: 1, retryCap: 99 }));
    expect(readProjectRules(dir).error).toMatch(/retryCap/);
  });
  it('a file over 64 KB is refused without being parsed', () => {
    write(dir, ' '.repeat(RULES_MAX_BYTES + 1));
    expect(readProjectRules(dir).error).toMatch(/64 KB/);
  });
});

describe('RulesService', () => {
  let root = '';
  let store: ReturnType<typeof createStore>;
  const broadcast = vi.fn<(topic: string, data: unknown) => void>();
  let svc: RulesService;
  let projectId = '';
  const makeProject = (git: boolean): string => {
    const path = mkdtempSync(join(root, 'p-'));
    if (git) mkdirSync(join(path, '.git'));
    projectId = store.projects.open(path).id;
    return path;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'quadro-svc-'));
    store = createStore(openDb(':memory:'));
    broadcast.mockReset();
    svc = new RulesService({ store, router: { broadcast: broadcast as never }, log: { warn: () => undefined, info: () => undefined } });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('detects git by walking up', () => {
    const path = makeProject(true);
    mkdirSync(join(path, 'sub'));
    expect(inGitRepo(join(path, 'sub'))).toBe(true);
  });

  it('with git: save writes the file atomically, drops the draft, announces; forProject reads it back', () => {
    const path = makeProject(true);
    store.settings.set(draftKey(projectId), { file: { version: 1 }, found: [] });
    const st = svc.save(projectId, { version: 1, retryCap: 6 });
    expect(st.storage).toBe('file');
    expect(st.rules.retryCap).toBe(6);
    expect(JSON.parse(readFileSync(join(path, RULES_REL), 'utf8'))).toEqual({ version: 1, retryCap: 6 });
    expect(svc.draft(projectId)).toBeUndefined();
    expect(broadcast).toHaveBeenCalledWith('rules.changed', { projectId });
  });

  it('with git: an invalid file keeps the defaults and reports the error', () => {
    const path = makeProject(true);
    write(path, '{nope');
    const st = svc.forProject(projectId);
    expect(st.error).toMatch(/JSON inválido/);
    expect(st.rules.retryCap).toBe(3);
  });

  it('with git: the cache follows the file when it changes', () => {
    const path = makeProject(true);
    write(path, JSON.stringify({ version: 1, retryCap: 2 }));
    expect(svc.forProject(projectId).rules.retryCap).toBe(2);
    write(path, JSON.stringify({ version: 1, retryCap: 7, testCommands: ['x'] }));
    expect(svc.forProject(projectId).rules.retryCap).toBe(7);
  });

  it('without git: rules live in the database and no file is created', () => {
    const path = makeProject(false);
    const st = svc.save(projectId, { version: 1, retryCap: 4 });
    expect(st.storage).toBe('db');
    expect(st.git).toBe(false);
    expect(store.settings.get(projectRulesKey(projectId))).toEqual({ version: 1, retryCap: 4 });
    expect(() => readFileSync(join(path, RULES_REL))).toThrow();
    expect(svc.forProject(projectId).rules.retryCap).toBe(4);
  });

  it('save rejects an invalid file', () => {
    makeProject(true);
    expect(() => svc.save(projectId, { version: 1, retryCap: 0 })).toThrow();
  });

  it('ensureDraft: once per project, announces, applies nothing', () => {
    const path = makeProject(true);
    writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } }));
    svc.ensureDraft(projectId);
    expect(svc.draft(projectId)?.file.testCommands).toEqual(['npm test']);
    expect(broadcast).toHaveBeenCalledWith('notify', expect.objectContaining({ projectId, message: expect.stringContaining('Sugeri regras') }));
    expect(() => readFileSync(join(path, RULES_REL))).toThrow();
    expect(svc.forProject(projectId).rules.testCommands).toEqual([]);

    svc.discardDraft(projectId);
    broadcast.mockClear();
    svc.ensureDraft(projectId); // already seen: a discarded draft does not come back
    expect(svc.draft(projectId)).toBeUndefined();
    expect(broadcast).not.toHaveBeenCalledWith('notify', expect.anything());
  });

  it('ensureDraft: skips a project that already has a file', () => {
    const path = makeProject(true);
    write(path, JSON.stringify({ version: 1 }));
    svc.ensureDraft(projectId);
    expect(svc.draft(projectId)).toBeUndefined();
  });

  it('forPane: team adjustment over the project over the default', () => {
    const path = makeProject(true);
    write(path, JSON.stringify({ version: 1, retryCap: 5 }));
    const lead = store.panes.create({ projectId, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', permissionMode: 'ask', role: 'master' } });
    const worker = store.panes.create({ projectId, kind: 'agent', ownerPaneId: lead.id, rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', permissionMode: 'ask', role: 'worker' } });
    expect(svc.forPane(worker.id).retryCap).toBe(5);
    svc.setTeamRules(lead.id, { retryCap: 2 });
    expect(svc.forPane(worker.id)).toMatchObject({ retryCap: 2, sources: { retryCap: 'time' } });
    svc.setTeamRules(lead.id, null);
    expect(svc.forPane(worker.id).retryCap).toBe(5);
    svc.setTeamRules(lead.id, { retryCap: 2 });
    svc.forgetPane(lead.id);
    expect(svc.forPane(worker.id).retryCap).toBe(5);
  });
});
