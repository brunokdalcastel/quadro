import { describe, expect, it } from 'vitest';
import { TRANSCRIPT_MAX_ITEMS } from '../../../shared/limits.js';
import type { AgentEvent } from '../../../shared/types.js';
import { followAfterScroll, fromStored, oldestSeq, pendingAfterHistory, reduce, type Item } from './transcriptModel.js';

const run = (events: AgentEvent[], t0 = 1000): Item[] => {
  let items: Item[] = [];
  events.forEach((e, i) => (items = reduce(items, e, t0 + i * 10)));
  return items;
};

describe('transcriptModel.reduce', () => {
  it('merges deltas into one streaming item and closes it with text.done', () => {
    const mid = run([
      { type: 'text.delta', itemId: 'a', delta: 'Hel' },
      { type: 'text.delta', itemId: 'a', delta: 'lo' },
    ]);
    expect(mid).toHaveLength(1);
    expect(mid[0]).toMatchObject({ kind: 'assistant', text: 'Hello', streaming: true });
    const done = reduce(mid, { type: 'text.done', itemId: 'a', text: 'Hello!' });
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ text: 'Hello!', streaming: false });
  });

  it('text.done without deltas adds a finished message', () => {
    expect(run([{ type: 'text.done', itemId: 'a', text: 'x' }])[0]).toMatchObject({ kind: 'assistant', streaming: false });
  });

  it('keeps separate messages for different itemIds', () => {
    const items = run([
      { type: 'text.done', itemId: 'a', text: '1' },
      { type: 'text.delta', itemId: 'b', delta: '2' },
    ]);
    expect(items.map((i) => i.kind === 'assistant' && i.itemId)).toEqual(['a', 'b']);
  });

  it('links tool.end to its tool.start', () => {
    const items = run([
      { type: 'tool.start', itemId: 't1', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool.end', itemId: 't1', ok: false, output: 'boom' },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'tool', name: 'Bash', done: true, ok: false, output: 'boom' });
  });

  it('ignores a tool.end whose start is unknown', () => {
    const before = run([{ type: 'user', text: 'hi' }]);
    expect(reduce(before, { type: 'tool.end', itemId: 'zz', ok: true })).toBe(before);
  });

  it('marks approvals as resolved and ignores duplicates', () => {
    const req: AgentEvent = { type: 'approval.request', approvalId: 'p1', title: 'Allow Bash?', detail: '{}' };
    let items = run([req, req]);
    expect(items).toHaveLength(1);
    items = reduce(items, { type: 'approval.resolved', approvalId: 'p1', decision: 'deny' });
    expect(items[0]).toMatchObject({ kind: 'approval', decision: 'deny' });
  });

  it('turn.end closes streaming text and records the duration since the last user message', () => {
    const items = run(
      [
        { type: 'user', text: 'q' },
        { type: 'text.delta', itemId: 'a', delta: 'x' },
        { type: 'turn.end', reason: 'completed', lastText: 'x' },
      ],
      0,
    );
    expect(items[1]).toMatchObject({ streaming: false });
    expect(items[2]).toMatchObject({ kind: 'turnEnd', reason: 'completed', durationMs: 20 });
  });

  it('does not mutate the previous list', () => {
    const a = run([{ type: 'text.delta', itemId: 'a', delta: 'x' }]);
    const snapshot = JSON.stringify(a);
    reduce(a, { type: 'text.delta', itemId: 'a', delta: 'y' });
    expect(JSON.stringify(a)).toBe(snapshot);
  });

  it('status and session events do not change the list', () => {
    const a = run([{ type: 'user', text: 'q' }]);
    expect(reduce(a, { type: 'status', status: 'working' })).toBe(a);
    expect(reduce(a, { type: 'session', sessionId: 's' })).toBe(a);
  });

  it('caps at TRANSCRIPT_MAX_ITEMS keeping the newest', () => {
    let items: Item[] = [];
    for (let i = 0; i < TRANSCRIPT_MAX_ITEMS + 5; i++) items = reduce(items, { type: 'user', text: String(i) });
    expect(items).toHaveLength(TRANSCRIPT_MAX_ITEMS);
    expect(items.at(-1)).toMatchObject({ text: String(TRANSCRIPT_MAX_ITEMS + 4) });
    expect(items[0]).toMatchObject({ text: '5' });
  });
});

describe('transcriptModel.fromStored', () => {
  it('rebuilds items from persisted rows and keeps seq/ts', () => {
    const items = fromStored([
      { seq: 5, kind: 'user', text: 'hi', ts: 100 },
      { seq: 6, kind: 'tool.start', text: 'Bash', meta: { itemId: 't', input: { command: 'ls' } }, ts: 110 },
      { seq: 7, kind: 'tool.end', text: 'out', meta: { itemId: 't', ok: true }, ts: 120 },
      { seq: 8, kind: 'text', text: 'done', meta: { itemId: 'a' }, ts: 130 },
      { seq: 9, kind: 'approval.request', text: 'Allow?', meta: { approvalId: 'p', detail: 'd' }, ts: 140 },
      { seq: 10, kind: 'approval.resolved', text: 'allow', meta: { approvalId: 'p' }, ts: 150 },
      { seq: 11, kind: 'turn.end', text: 'done', meta: { reason: 'completed' }, ts: 160 },
      { seq: 12, kind: 'weird', text: '?', ts: 170 },
    ]);
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'assistant', 'approval', 'turnEnd']);
    expect(items[1]).toMatchObject({ done: true, output: 'out' });
    expect(items[3]).toMatchObject({ decision: 'allow' });
    expect(items[4]).toMatchObject({ durationMs: 60 });
    expect(oldestSeq(items)).toBe(5);
  });

  it('keeps the sender of messages from another agent and drops a malformed one', () => {
    const from = { role: 'coordinator', paneId: 'p0', number: 0, title: 'Coordenador', agent: 'claude' } as const;
    const items = fromStored([
      { seq: 1, kind: 'user', text: 'from coord', meta: { from }, ts: 1 },
      { seq: 2, kind: 'user', text: 'bad', meta: { from: { role: 'x' } }, ts: 2 },
    ]);
    expect(items[0]).toMatchObject({ kind: 'user', from });
    expect(items[1]).not.toHaveProperty('from');
    expect(reduce([], { type: 'user', text: 'live', from })[0]).toMatchObject({ from });
  });

  it('keeps the "allow always" action and decision of connector approvals', () => {
    const items = fromStored([
      { seq: 1, kind: 'approval.request', text: 'Permitir x · y?', meta: { approvalId: 'a', detail: '{}', actions: ['allow_always', 'bogus'] }, ts: 1 },
      { seq: 2, kind: 'approval.resolved', text: 'allow_always', meta: { approvalId: 'a' }, ts: 2 },
      { seq: 3, kind: 'approval.request', text: 'Allow?', meta: { approvalId: 'b', detail: '{}' }, ts: 3 },
    ]);
    expect(items[0]).toMatchObject({ kind: 'approval', actions: ['allow_always'], decision: 'allow_always' });
    expect(items[1]).not.toHaveProperty('actions');
    const live = reduce([], { type: 'approval.request', approvalId: 'c', title: 't', detail: 'd', actions: ['allow_always'] });
    expect(live[0]).toMatchObject({ actions: ['allow_always'] });
  });

  it('tolerates rows without meta', () => {
    expect(fromStored([{ seq: 1, kind: 'turn.end', text: 'x', ts: 1 }])[0]).toMatchObject({ reason: 'completed' });
  });
});

describe('transcriptModel.pendingAfterHistory', () => {
  it('drops persisted-kind events and deltas of messages already in history', () => {
    const history = fromStored([{ seq: 1, kind: 'text', text: 'a', meta: { itemId: 'a' }, ts: 1 }]);
    const buffered: AgentEvent[] = [
      { type: 'text.delta', itemId: 'a', delta: 'x' },
      { type: 'text.delta', itemId: 'b', delta: 'y' },
      { type: 'user', text: 'dup' },
    ];
    expect(pendingAfterHistory(buffered, history)).toEqual([{ type: 'text.delta', itemId: 'b', delta: 'y' }]);
  });
});

describe('transcriptModel lead status (§C3)', () => {
  const events = [{ paneId: 'a', number: 3, title: 'Time A', agent: 'claude' as const, kind: 'turn' as const, text: 'ok', ts: 1 }];

  it('adds a leadStatus item (not a user message) that starts the turn timer', () => {
    let items = reduce([], { type: 'lead.status', text: 'full text', events, more: 2 }, 1000);
    expect(items[0]).toMatchObject({ kind: 'leadStatus', text: 'full text', more: 2, events });
    items = reduce(items, { type: 'turn.end', reason: 'completed', lastText: '' }, 4000);
    expect(items[1]).toMatchObject({ kind: 'turnEnd', durationMs: 3000 });
  });

  it('round-trips through the stored row and drops invalid events', () => {
    const items = fromStored([{ seq: 1, kind: 'leadStatus', text: 'full', meta: { events: [...events, { bad: true }], more: 1 }, ts: 5 }]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'leadStatus', text: 'full', more: 1, events });
  });

  it('guard.block adds an item; the release event flips it instead of adding another', () => {
    let items = reduce([], { type: 'guard.block', rule: 'testes', path: 'tests/a.ts' });
    expect(items).toMatchObject([{ kind: 'guard', rule: 'testes', path: 'tests/a.ts', released: false }]);
    items = reduce(items, { type: 'guard.block', rule: 'testes', path: 'tests/a.ts', released: true });
    expect(items).toMatchObject([{ kind: 'guard', released: true }]);
    expect(reduce([], { type: 'guard.block', rule: 'x', path: 'p', released: true })).toEqual([]);
  });

  it('persisted guard rows come back as the same items', () => {
    const items = fromStored([
      { seq: 1, kind: 'guard', text: 'testes', meta: { path: 'tests/a.ts' }, ts: 1 },
      { seq: 2, kind: 'guard', text: 'testes', meta: { path: 'tests/a.ts', released: true }, ts: 2 },
    ]);
    expect(items).toMatchObject([{ kind: 'guard', rule: 'testes', path: 'tests/a.ts', released: true }]);
  });
});

describe('followAfterScroll', () => {
  const el = (scrollTop: number, scrollHeight = 2000, clientHeight = 500) => ({ scrollTop, scrollHeight, clientHeight });

  it('follows when the list is at or near the end', () => {
    expect(followAfterScroll(false, 1500, el(1500))).toBe(true);
    expect(followAfterScroll(false, 0, el(1470))).toBe(true);
  });

  it('stops following when the user scrolls up', () => {
    expect(followAfterScroll(true, 1500, el(1200))).toBe(false);
  });

  it('keeps following when content grew below the position the list was moved to', () => {
    // moved to the end (1500 of 2000), then 300 px arrived before the scroll event: 300 px from the end, not moved up
    expect(followAfterScroll(true, 1500, el(1500, 2300))).toBe(true);
  });

  it('does not start following away from the end', () => {
    expect(followAfterScroll(false, 800, el(900))).toBe(false);
  });
});
