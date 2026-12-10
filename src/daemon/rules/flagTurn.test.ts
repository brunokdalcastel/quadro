import { describe, expect, it } from 'vitest';
import type { ChangesResult } from '../git/changes.js';
import { nullLogger } from '../log.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import type { AgentEvent, Pane } from '../../shared/types.js';
import { protectedChanges, relativeToSubdir, TurnFlagger, TurnFlags } from './flagTurn.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;
const GROUPS = [
  { name: 'testes', paths: ['**/tests/**', '**/*.test.*'] },
  { name: 'ci', paths: ['.github/workflows/**'] },
];

describe('protectedChanges', () => {
  it('groups protected files by rule and ignores the rest', () => {
    const r = protectedChanges([{ path: 'src/a.ts' }, { path: 'tests/a.test.ts' }, { path: 'Tests/B.test.ts' }, { path: '.github/workflows/ci.yml' }], GROUPS);
    expect(r).toEqual([
      { rule: 'testes', paths: ['tests/a.test.ts', 'Tests/B.test.ts'] },
      { rule: 'ci', paths: ['.github/workflows/ci.yml'] },
    ]);
  });
  it('returns nothing for no files or no groups', () => {
    expect(protectedChanges([], GROUPS)).toEqual([]);
    expect(protectedChanges([{ path: 'tests/a.test.ts' }], [])).toEqual([]);
  });
});

describe('relativeToSubdir', () => {
  it('strips the subfolder and drops files outside it', () => {
    expect(relativeToSubdir('app/tests/a.ts', 'app')).toBe('tests/a.ts');
    expect(relativeToSubdir('other/a.ts', 'app')).toBeUndefined();
    expect(relativeToSubdir('a.ts', '')).toBe('a.ts');
  });
});

function setup(files: () => { path: string }[], opts: { role?: 'worker' | 'master'; workerRole?: 'implementer' | 'reviewer'; mode?: ChangesResult['mode'] } = {}) {
  const store = createStore(openDb(':memory:'));
  const project = store.projects.open('C:/tmp/quadro-flag-test');
  const pane = store.panes.create({
    projectId: project.id,
    kind: 'agent',
    rect: { x: 0, y: 0, w: 1, h: 1 },
    config: { agent: 'codex', role: opts.role ?? 'worker', permissionMode: 'ask', ...(opts.workerRole && { workerRole: opts.workerRole }) },
  }) as AgentPane;
  const injected: AgentEvent[] = [];
  const flags = new TurnFlags();
  const flagger = new TurnFlagger({
    store,
    agents: { inject: (_id: string, e: AgentEvent) => void injected.push(e), guardedGroups: () => GROUPS },
    log: nullLogger,
    flags,
    snapshotFor: () => undefined,
    changes: async () => ({ mode: opts.mode ?? 'turn', files: files().map((f) => ({ ...f, status: 'M' as const, binary: false, hunks: [], truncated: false, added: 1, removed: 0 })), truncated: false }),
    now: () => 1000,
  });
  return { store, pane, flagger, injected, flags };
}

describe('TurnFlagger', () => {
  it('flags a protected edit once, records it and keeps it for the receipt', async () => {
    const t = setup(() => [{ path: 'tests/x.test.ts' }, { path: 'src/a.ts' }]);
    await t.flagger.onTurnEnd(t.pane.id);
    expect(t.injected).toEqual([{ type: 'guard.flag', rule: 'testes', paths: ['tests/x.test.ts'] }]);
    expect(t.store.events.list(t.pane.projectId, { kinds: ['rule.flagged'] })).toHaveLength(1);
    expect(t.flags.list(t.pane.id)).toEqual([{ ts: 1000, rule: 'testes', paths: ['tests/x.test.ts'] }]);
    // Same file still changed next turn: not repeated.
    await t.flagger.onTurnEnd(t.pane.id);
    expect(t.injected).toHaveLength(1);
  });

  it('flags again after the file was reverted and edited anew', async () => {
    let files = [{ path: 'tests/x.test.ts' }];
    const t = setup(() => files);
    await t.flagger.onTurnEnd(t.pane.id);
    files = [];
    await t.flagger.onTurnEnd(t.pane.id);
    files = [{ path: 'tests/x.test.ts' }];
    await t.flagger.onTurnEnd(t.pane.id);
    expect(t.injected).toHaveLength(2);
  });

  it('does nothing without git, for non-workers and for read-only roles', async () => {
    const none = setup(() => [{ path: 'tests/x.test.ts' }], { mode: 'none' });
    await none.flagger.onTurnEnd(none.pane.id);
    const lead = setup(() => [{ path: 'tests/x.test.ts' }], { role: 'master' });
    await lead.flagger.onTurnEnd(lead.pane.id);
    const reviewer = setup(() => [{ path: 'tests/x.test.ts' }], { workerRole: 'reviewer' });
    await reviewer.flagger.onTurnEnd(reviewer.pane.id);
    expect([none, lead, reviewer].flatMap((t) => t.injected)).toEqual([]);
  });

  it('never throws when the diff fails', async () => {
    const t = setup(() => []);
    const bad = new TurnFlagger({ store: t.store, agents: { inject: () => undefined, guardedGroups: () => GROUPS }, log: nullLogger, flags: t.flags, snapshotFor: () => undefined, changes: () => Promise.reject(new Error('boom')) });
    await expect(bad.onTurnEnd(t.pane.id)).resolves.toBeUndefined();
  });
});
