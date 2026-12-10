import { describe, expect, it } from 'vitest';
import type { AgentEvent, Pane } from '../../shared/types.js';
import { nullLogger } from '../log.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { GuardMonitor, targetPaths } from './guardMonitor.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;
const GROUPS = [{ name: 'testes', paths: ['**/tests/**', '**/*.test.*'] }];
const DENIED = '<tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>';

function setup(status: 'idle' | 'working' = 'idle') {
  const store = createStore(openDb(':memory:'));
  const project = store.projects.open('C:/tmp/quadro-guard-test');
  const lead = store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'master', permissionMode: 'ask' } }) as AgentPane;
  const worker = store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, ownerPaneId: lead.id, config: { agent: 'claude', role: 'worker', permissionMode: 'ask' } }) as AgentPane;
  let listener: ((paneId: string, e: AgentEvent) => void) | undefined;
  const injected: AgentEvent[] = [];
  const calls: string[] = [];
  const agents = {
    onEvent: (fn: typeof listener) => {
      listener = fn;
      return () => undefined;
    },
    inject: (_id: string, e: AgentEvent) => {
      injected.push(e);
      listener?.(worker.id, e); // the manager calls its listeners after recording
    },
    isRunning: () => true,
    state: () => ({ status }),
    stop: async () => void calls.push('stop'),
    start: async () => void calls.push('start'),
  };
  const sent: string[] = [];
  const monitor = new GuardMonitor({ store, router: { broadcast: (t: string) => void sent.push(t) } as never, agents: agents as never, log: nullLogger, groupsFor: () => GROUPS });
  const emit = (e: AgentEvent): void => listener?.(worker.id, e);
  return { store, worker, monitor, emit, injected, calls, sent };
}

const start = (itemId: string, name: string, input: unknown): AgentEvent => ({ type: 'tool.start', itemId, name, input });
const end = (itemId: string, ok: boolean, output?: string): AgentEvent => ({ type: 'tool.end', itemId, ok, ...(output !== undefined && { output }) });

describe('targetPaths', () => {
  it('reads file_path / notebook_path and the targets of redirections', () => {
    expect(targetPaths('Edit', { file_path: 'tests/a.ts' })).toEqual(['tests/a.ts']);
    expect(targetPaths('NotebookEdit', { notebook_path: 'n.ipynb' })).toEqual(['n.ipynb']);
    expect(targetPaths('Bash', { command: 'echo hi > tests/redir.txt && cat x >> "a b.txt"' })).toEqual(['tests/redir.txt', 'a b.txt']);
    expect(targetPaths('Bash', { command: 'ls 2>/dev/null' })).toEqual([]);
    expect(targetPaths('Edit', null)).toEqual([]);
  });
});

describe('GuardMonitor', () => {
  it('a refused edit in a protected path becomes guard.block (once per rule and turn)', () => {
    const { worker, emit, injected, store } = setup();
    const cwd = 'C:/tmp/quadro-guard-test';
    emit(start('t1', 'Edit', { file_path: `${cwd}/tests/billing.test.ts` }));
    emit(end('t1', false, DENIED));
    emit(start('t2', 'Write', { file_path: 'tests/other.ts' }));
    emit(end('t2', false, DENIED));
    expect(injected).toEqual([{ type: 'guard.block', rule: 'testes', path: 'tests/billing.test.ts' }]);
    expect(store.events.list(worker.projectId, { kinds: ['rule.blocked'] })).toHaveLength(1);
    emit({ type: 'turn.end', reason: 'completed', lastText: '' });
    emit(start('t3', 'Write', { file_path: 'tests/other.ts' }));
    emit(end('t3', false, DENIED));
    expect(injected).toHaveLength(2);
  });

  it('does not fire for a refusal outside the protected paths, a successful edit or another error', () => {
    const { emit, injected } = setup();
    emit(start('a', 'Edit', { file_path: 'src/b.ts' }));
    emit(end('a', false, DENIED));
    emit(start('b', 'Edit', { file_path: 'tests/a.ts' }));
    emit(end('b', true, 'ok'));
    emit(start('c', 'Edit', { file_path: 'tests/a.ts' }));
    emit(end('c', false, 'ENOENT'));
    emit(start('d', 'Edit', { file_path: 'C:/elsewhere/tests/a.ts' }));
    emit(end('d', false, DENIED));
    expect(injected).toEqual([]);
  });

  it('catches a Bash redirection into a protected path', () => {
    const { emit, injected } = setup();
    emit(start('b', 'Bash', { command: 'echo hi > tests/redir.txt' }));
    emit(end('b', false, 'Permission to use Bash with command echo hi > tests/redir.txt has been denied.'));
    expect(injected).toEqual([{ type: 'guard.block', rule: 'testes', path: 'tests/redir.txt' }]);
  });

  it('release stores the rule, records it and restarts an idle worker', async () => {
    const { monitor, worker, store, calls } = setup('idle');
    monitor.release(worker.id, 'testes');
    await new Promise((r) => setTimeout(r, 0));
    const pane = store.panes.get(worker.id) as AgentPane;
    expect(pane.config.releasedRules).toEqual(['testes']);
    expect(store.events.list(worker.projectId, { kinds: ['rule.released'] })).toHaveLength(1);
    expect(calls).toEqual(['stop', 'start']);
    monitor.release(worker.id, 'testes'); // twice: no second event
    expect(store.events.list(worker.projectId, { kinds: ['rule.released'] })).toHaveLength(1);
  });

  it('a busy worker restarts only when the turn ends', async () => {
    const { monitor, worker, emit, calls } = setup('working');
    monitor.release(worker.id, 'testes');
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([]);
    emit({ type: 'turn.end', reason: 'completed', lastText: '' });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['stop', 'start']);
  });

  it('refuses an unknown rule and a pane that is not a worker', () => {
    const { monitor, worker, store } = setup();
    expect(() => monitor.release(worker.id, 'nope')).toThrow(/unknown rule/);
    const lead = store.panes.listByProject(worker.projectId).find((p) => p.kind === 'agent' && p.config.role === 'master');
    expect(() => monitor.release(lead!.id, 'testes')).toThrow(/only workers/);
  });

  it('a release reported by the agent (agy approval) is applied without a restart', async () => {
    const { worker, emit, store, calls } = setup();
    emit({ type: 'guard.block', rule: 'testes', path: 'tests/a.ts', released: true });
    expect((store.panes.get(worker.id) as AgentPane).config.releasedRules).toEqual(['testes']);
    expect(calls).toEqual([]);
  });
});
