import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../store/db.js';
import { createStore, type Store } from '../store/index.js';
import {
  coordinatorDefaults,
  coordinatorHistory,
  CoordinatorError,
  DEFAULTS_KEY,
  ensureCoordinator,
  findCoordinator,
  newConversation,
  resumeConversation,
  type CoordinatorDeps,
} from './coordinator.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(path = ':memory:') {
  const db = openDb(path);
  const store = createStore(db);
  const broadcast = vi.fn();
  const stop = vi.fn(async () => {});
  const deps: CoordinatorDeps = { store, router: { broadcast }, agents: { stop } };
  return { db, store, deps, broadcast, stop };
}

function project(store: Store, path = 'C:\\proj'): string {
  return store.projects.open(path).id;
}

/** Simulates the CLI reporting a session and a short exchange. */
function talk(store: Store, paneId: string, sessionId: string, user: string): void {
  const p = store.panes.get(paneId);
  if (!p || p.kind !== 'agent') throw new Error('no pane');
  store.panes.update(paneId, { config: { ...p.config, sessionId } });
  store.transcript.append(paneId, [
    { kind: 'user', text: user },
    { kind: 'assistant', text: `reply to ${user}` },
  ]);
}

describe('coordinator.ensure', () => {
  it('creates one hidden coordinator per project and is idempotent', () => {
    const { store, deps, broadcast } = setup();
    const a = project(store, 'C:\\a');
    const b = project(store, 'C:\\b');
    const c1 = ensureCoordinator(deps, a);
    const c2 = ensureCoordinator(deps, a);
    const other = ensureCoordinator(deps, b);
    expect(c2.id).toBe(c1.id);
    expect(other.id).not.toBe(c1.id);
    expect(c1.hidden).toBe(true);
    expect(c1.number).toBe(0);
    expect(c1.config).toMatchObject({ role: 'coordinator', agent: 'claude', permissionMode: 'auto' });
    expect(c1.config.sessionId).toBeUndefined();
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it('does not use up visible pane numbers and is left out of listVisible', () => {
    const { store, deps } = setup();
    const p = project(store);
    ensureCoordinator(deps, p);
    const term = store.panes.create({ projectId: p, kind: 'note', rect: { x: 0, y: 0, w: 10, h: 10 }, config: {} });
    expect(term.number).toBe(1);
    expect(store.panes.listVisible(p).map((x) => x.id)).toEqual([term.id]);
    expect(store.panes.listByProject(p)).toHaveLength(2);
  });

  it('uses coordinator.defaults and falls back when they are invalid', () => {
    const { store, deps } = setup();
    store.settings.set(DEFAULTS_KEY, { agent: 'codex', model: 'gpt-x', permissionMode: 'acceptEdits' });
    expect(ensureCoordinator(deps, project(store)).config).toMatchObject({ agent: 'codex', model: 'gpt-x', permissionMode: 'acceptEdits' });
    store.settings.set(DEFAULTS_KEY, { agent: 'nope' });
    expect(coordinatorDefaults(store)).toEqual({ agent: 'claude', permissionMode: 'auto' });
  });

  it('rejects an unknown project', () => {
    const { deps } = setup();
    expect(() => ensureCoordinator(deps, 'proj_missing')).toThrow(CoordinatorError);
  });

  it('survives a daemon restart (same pane after reopening the db)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'quadro-coord-'));
    dirs.push(dir);
    const file = join(dir, 'q.db');
    const first = setup(file);
    const p = project(first.store);
    const id = ensureCoordinator(first.deps, p).id;
    first.db.close();
    const second = setup(file);
    expect(ensureCoordinator(second.deps, p).id).toBe(id);
    expect(second.broadcast).not.toHaveBeenCalled();
    second.db.close();
  });
});

describe('coordinator conversations', () => {
  it('newConversation files the current one and clears the pane', async () => {
    const { store, deps, stop } = setup();
    const p = project(store);
    const c = ensureCoordinator(deps, p);
    talk(store, c.id, 's1', 'what is running?');
    const fresh = await newConversation(deps, p, 1000);
    expect(stop).toHaveBeenCalledWith(c.id);
    expect(fresh.config.sessionId).toBeUndefined();
    expect(store.transcript.count(c.id)).toBe(0);
    expect(coordinatorHistory(store, p)).toEqual([{ sessionId: 's1', agent: 'claude', title: 'what is running?', closedAt: 1000 }]);
  });

  it('keeps coordinator history apart from closed canvas agents', async () => {
    const { store, deps } = setup();
    const p = project(store);
    const c = ensureCoordinator(deps, p);
    talk(store, c.id, 's1', 'hi');
    await newConversation(deps, p);
    expect(store.settings.get(`agent.sessions.${p}`)).toBeUndefined();
  });

  it('newConversation without a session just clears', async () => {
    const { store, deps } = setup();
    const p = project(store);
    const c = ensureCoordinator(deps, p);
    store.transcript.append(c.id, [{ kind: 'error', text: 'boom' }]);
    await newConversation(deps, p);
    expect(store.transcript.count(c.id)).toBe(0);
    expect(coordinatorHistory(store, p)).toEqual([]);
  });

  it('resume swaps conversations both ways, with their transcripts', async () => {
    const { store, deps } = setup();
    const p = project(store);
    const c = ensureCoordinator(deps, p);
    talk(store, c.id, 's1', 'first');
    await newConversation(deps, p, 1);
    talk(store, c.id, 's2', 'second');

    const back = await resumeConversation(deps, p, 's1', 2);
    expect(back.config.sessionId).toBe('s1');
    expect(store.transcript.list(c.id).map((i) => i.text)).toEqual(['first', 'reply to first']);
    expect(coordinatorHistory(store, p).map((s) => s.sessionId)).toEqual(['s2']);

    await resumeConversation(deps, p, 's2', 3);
    expect(store.transcript.list(c.id).map((i) => i.text)).toEqual(['second', 'reply to second']);
    expect(coordinatorHistory(store, p).map((s) => s.sessionId)).toEqual(['s1']);
  });

  it('resume restores the CLI and model of that conversation', async () => {
    const { store, deps } = setup();
    const p = project(store);
    const c = ensureCoordinator(deps, p);
    store.panes.update(c.id, { config: { ...c.config, agent: 'codex', model: 'm1' } });
    talk(store, c.id, 's1', 'x');
    await newConversation(deps, p);
    const cur = findCoordinator(store, p)!;
    store.panes.update(c.id, { config: { ...cur.config, agent: 'claude', model: 'm2' } });
    const back = await resumeConversation(deps, p, 's1');
    expect(back.config).toMatchObject({ agent: 'codex', model: 'm1', sessionId: 's1' });
  });

  it('resume rejects an unknown session', async () => {
    const { store, deps } = setup();
    const p = project(store);
    ensureCoordinator(deps, p);
    await expect(resumeConversation(deps, p, 'nope')).rejects.toThrow(CoordinatorError);
  });

  it('drops archived transcripts that fell out of the capped history', async () => {
    const { store, deps, db } = setup();
    const p = project(store);
    const c = ensureCoordinator(deps, p);
    for (let i = 0; i < 22; i++) {
      talk(store, c.id, `s${i}`, `m${i}`);
      await newConversation(deps, p, i);
    }
    const kept = new Set(coordinatorHistory(store, p).map((s) => s.sessionId));
    expect(kept.size).toBe(20);
    const archived = (db.prepare('SELECT DISTINCT session_id AS s FROM transcript_archive').all() as { s: string }[]).map((r) => r.s);
    expect(new Set(archived)).toEqual(kept);
  });
});
