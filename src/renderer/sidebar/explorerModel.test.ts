import { describe, expect, it } from 'vitest';
import type { Pane } from '../../shared/types.js';
import { buildTree, clearUnread, filterNodes, moveInOrder, nextUnread, rowState, sortNodes, type ExplorerContext } from './explorerModel.js';

const rect = { x: 0, y: 0, w: 100, h: 100 };
let seq = 0;
function agent(id: string, role: 'master' | 'worker' | 'solo' | 'coordinator', extra: Partial<Pane> = {}): Pane {
  return {
    id,
    projectId: 'p',
    title: `Agente ${id}`,
    number: ++seq,
    rect,
    createdAt: 1000 + seq,
    kind: 'agent',
    config: { agent: 'claude', role, permissionMode: 'ask' },
    ...extra,
  } as Pane;
}
function term(id: string, extra: Partial<Pane> = {}): Pane {
  return { id, projectId: 'p', title: `Terminal ${id}`, number: ++seq, rect, createdAt: 1000 + seq, kind: 'terminal', config: { shell: 'pwsh', cwd: 'C:/' }, ...extra } as Pane;
}
const ctx = (c: Partial<ExplorerContext> = {}): ExplorerContext => ({ status: {}, unread: {}, activity: {}, ...c });
const ids = (nodes: { pane: Pane }[]) => nodes.map((n) => n.pane.id);

describe('rowState', () => {
  it('maps status and unread to the dot', () => {
    expect(rowState('awaiting_approval', true)).toBe('awaiting');
    expect(rowState('working', true)).toBe('working');
    expect(rowState('starting', false)).toBe('working');
    expect(rowState('idle', true)).toBe('unread');
    expect(rowState('idle', false)).toBe('idle');
    expect(rowState(undefined, false)).toBe('idle');
  });
});

describe('buildTree', () => {
  it('nests members under their lead and leaves out hidden panes and labels', () => {
    const lead = agent('L', 'master');
    const w = agent('W', 'worker', { ownerPaneId: 'L' });
    const t = term('T', { ownerPaneId: 'L' });
    const solo = agent('S', 'solo');
    const orphan = agent('O', 'worker', { ownerPaneId: 'gone' });
    const coord = agent('C', 'coordinator', { hidden: true, number: 0 });
    const label = { ...term('X'), kind: 'label', config: {} } as Pane;
    const nodes = buildTree([lead, w, t, solo, orphan, coord, label], ctx());
    expect(ids(nodes)).toEqual(['L', 'S', 'O']);
    expect(nodes[0]?.members.map((m) => m.id)).toEqual(['W', 'T']);
  });

  it('a team takes the most urgent state and the latest activity of its members', () => {
    const lead = agent('L', 'master');
    const w1 = agent('W1', 'worker', { ownerPaneId: 'L' });
    const w2 = agent('W2', 'worker', { ownerPaneId: 'L' });
    const [n] = buildTree([lead, w1, w2], ctx({ status: { L: 'idle', W1: 'working', W2: 'awaiting_approval' }, activity: { W1: 9000 } }));
    expect(n?.state).toBe('awaiting');
    expect(n?.activity).toBe(9000);
  });
});

describe('sortNodes', () => {
  const a = agent('A', 'solo');
  const b = agent('B', 'solo');
  const c = agent('C', 'solo');
  const d = agent('D', 'solo');
  const e = agent('E', 'solo');
  const nodes = buildTree(
    [a, b, c, d, e],
    ctx({
      status: { A: 'idle', B: 'working', C: 'awaiting_approval', D: 'idle', E: 'working' },
      unread: { D: true },
      activity: { B: 100, E: 200 },
    }),
  );

  it('groups by status: awaiting → working → unread → idle, newest activity first', () => {
    expect(ids(sortNodes(nodes, { manual: false, order: [] }))).toEqual(['C', 'E', 'B', 'D', 'A']);
  });

  it('manual mode follows the saved order and appends unknown rows', () => {
    expect(ids(sortNodes(nodes, { manual: true, order: ['D', 'A', 'zzz'] }))).toEqual(['D', 'A', 'B', 'C', 'E']);
  });
});

describe('moveInOrder', () => {
  it('moves before a target or to the end', () => {
    expect(moveInOrder(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(moveInOrder(['a', 'b', 'c'], 'a', null)).toEqual(['b', 'c', 'a']);
    expect(moveInOrder(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'b', 'c']);
  });
});

describe('filterNodes', () => {
  it('matches title ignoring accents/case and number, keeping only matching members', () => {
    const lead = agent('L', 'master', { title: 'Time OS', number: 7 });
    const w = agent('W', 'worker', { ownerPaneId: 'L', title: 'Revisão', number: 8 });
    const w2 = agent('W2', 'worker', { ownerPaneId: 'L', title: 'Testes', number: 9 });
    const s = agent('S', 'solo', { title: 'Solto', number: 12 });
    const nodes = buildTree([lead, w, w2, s], ctx());
    expect(ids(filterNodes(nodes, 'time'))).toEqual(['L']);
    expect(filterNodes(nodes, 'time')[0]?.members).toHaveLength(2);
    const byMember = filterNodes(nodes, 'REVISAO');
    expect(ids(byMember)).toEqual(['L']);
    expect(byMember[0]?.members.map((m) => m.id)).toEqual(['W']);
    expect(ids(filterNodes(nodes, '#12'))).toEqual(['S']);
    expect(ids(filterNodes(nodes, '1'))).toEqual([]);
    expect(filterNodes(nodes, '  ')).toBe(nodes);
  });
});

describe('unread', () => {
  it('marks a pane that finished a turn while out of focus', () => {
    expect(nextUnread({}, 'a', 'working', 'idle', 'b')).toEqual({ a: true });
    expect(nextUnread({}, 'a', 'working', 'error', undefined)).toEqual({ a: true });
  });

  it('does not mark the focused pane, starts or other transitions', () => {
    const u = {};
    expect(nextUnread(u, 'a', 'working', 'idle', 'a')).toBe(u);
    expect(nextUnread(u, 'a', 'idle', 'working', 'b')).toBe(u);
    expect(nextUnread(u, 'a', 'starting', 'idle', 'b')).toBe(u);
  });

  it('clears on focus', () => {
    expect(clearUnread({ a: true, b: true }, 'a')).toEqual({ b: true });
    const u = { b: true };
    expect(clearUnread(u, 'a')).toBe(u);
  });
});
