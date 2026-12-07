import { describe, expect, it } from 'vitest';
import type { Item } from '../panes/agent/transcriptModel.js';
import { turnRows, type TurnRow } from './turnRows.js';

let key = 0;
const user = (text = 'oi'): Item => ({ key: ++key, ts: 0, kind: 'user', text });
const said = (text: string): Item => ({ key: ++key, ts: 0, kind: 'assistant', itemId: `a${key}`, text, streaming: false });
const tool = (name = 'mcp__quadro__list_teams', ok = true, done = true): Item => ({
  key: ++key,
  ts: 0,
  kind: 'tool',
  itemId: `t${key}`,
  name,
  input: {},
  done,
  ok,
  output: '',
});
const end = (durationMs = 39_000): Item => ({ key: ++key, ts: 0, kind: 'turnEnd', reason: 'completed', durationMs });
const approval = (): Item => ({ key: ++key, ts: 0, kind: 'approval', approvalId: `p${key}`, title: 't', detail: 'd' });
const lead = (): Item => ({ key: ++key, ts: 0, kind: 'leadStatus', text: 'x', events: [], more: 0 });

/** Compact view: item kinds, and `work(N)` for work rows with N folded items. */
const shape = (rows: TurnRow[]): string[] => rows.map((r) => (r.kind === 'work' ? `work(${r.items.length})` : r.item.kind));

describe('turnRows', () => {
  it('folds tools and intermediate messages, keeping trigger, answer and turn end', () => {
    const rows = turnRows([user(), said('vou ver'), tool(), tool(), said('pronto'), end()]);
    expect(shape(rows)).toEqual(['user', 'work(3)', 'assistant', 'turnEnd']);
    const work = rows[1];
    expect(work?.kind === 'work' && work.actions).toBe(2);
    expect(work?.kind === 'work' && work.durationMs).toBe(39_000);
    expect(work?.kind === 'work' && work.running).toBe(false);
  });

  it('leaves a turn without tools as plain messages', () => {
    expect(shape(turnRows([user(), said('oi'), end()]))).toEqual(['user', 'assistant', 'turnEnd']);
  });

  it('keeps several plain messages visible except the last one folded into work', () => {
    expect(shape(turnRows([user(), said('a'), said('b'), end()]))).toEqual(['user', 'work(1)', 'assistant', 'turnEnd']);
  });

  it('keeps approvals and errors visible, in order', () => {
    const rows = turnRows([user(), tool(), approval(), tool(), { key: ++key, ts: 0, kind: 'error', text: 'x' }, said('fim'), end()]);
    expect(shape(rows)).toEqual(['user', 'work(2)', 'approval', 'error', 'assistant', 'turnEnd']);
  });

  it('marks the open last turn as running and has no answer while a tool runs last', () => {
    const rows = turnRows([user(), said('vou'), tool('mcp__quadro__create_team_lead', true, false)]);
    expect(shape(rows)).toEqual(['user', 'work(2)']);
    expect(rows[1]?.kind === 'work' && rows[1].running).toBe(true);
  });

  it('counts failures and ignores hidden tools', () => {
    const rows = turnRows([user(), tool('ToolSearch'), tool('x', false), tool('y'), said('ok'), end()]);
    expect(shape(rows)).toEqual(['user', 'work(2)', 'assistant', 'turnEnd']);
    const w = rows[1];
    expect(w?.kind === 'work' && [w.actions, w.failed]).toEqual([2, 1]);
  });

  it('treats lead status as a turn trigger', () => {
    expect(shape(turnRows([lead(), tool(), said('ok'), end(), user(), said('b'), end()]))).toEqual([
      'leadStatus',
      'work(1)',
      'assistant',
      'turnEnd',
      'user',
      'assistant',
      'turnEnd',
    ]);
  });

  it('closes an unfinished segment when a new trigger arrives, without marking it running', () => {
    const rows = turnRows([user(), tool(), user('de novo'), said('ok'), end()]);
    expect(shape(rows)).toEqual(['user', 'work(1)', 'user', 'assistant', 'turnEnd']);
    expect(rows[1]?.kind === 'work' && rows[1].running).toBe(false);
  });

  it('handles history that starts mid-turn', () => {
    expect(shape(turnRows([tool(), said('fim'), end()]))).toEqual(['work(1)', 'assistant', 'turnEnd']);
  });
});
