import { describe, expect, it } from 'vitest';
import type { Pane } from '../../shared/types.js';
import type { TeamCharter } from '../../shared/teamCharter.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { TaskTokens, tokensLabel, turnTokens } from './taskTokens.js';

describe('turnTokens', () => {
  it('Claude: input + cache creation + output; cache reads do not count', () => {
    expect(turnTokens('claude', { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 9000, output_tokens: 50 })).toEqual({ tokens: 260 });
    expect(turnTokens('claude', undefined)).toEqual({ tokens: undefined });
  });
  it('Codex: difference of the thread total since the previous turn', () => {
    const usage = (inTok: number, cached: number, out: number) => ({ total: { inputTokens: inTok, cachedInputTokens: cached, outputTokens: out }, last: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 10 } });
    expect(turnTokens('codex', usage(1000, 400, 100))).toEqual({ tokens: 70, total: 700 }); // first turn seen: last request
    expect(turnTokens('codex', usage(3000, 1400, 300), 700)).toEqual({ tokens: 1200, total: 1900 });
  });
  it('Antigravity reports nothing', () => {
    expect(turnTokens('antigravity', { anything: 1 })).toEqual({ tokens: undefined });
  });
  it('labels counts', () => {
    expect(tokensLabel(950)).toBe('950');
    expect(tokensLabel(180_400)).toBe('180 mil');
    expect(tokensLabel(1_500_000)).toBe('1,5 mi');
    expect(tokensLabel(2_000_000)).toBe('2 mi');
  });
});

type AgentPane = Extract<Pane, { kind: 'agent' }>;
const charter = (tokenBudget?: number): TeamCharter => ({ version: 1, goal: 'x', done: [], dont: [], roles: [], limits: { maxParallel: 3, isolate: 'auto', ...(tokenBudget !== undefined && { tokenBudget }) } }) as unknown as TeamCharter;

function setup(budget?: number) {
  const store = createStore(openDb(':memory:'));
  const projectId = store.projects.open('C:\\proj').id;
  const mk = (role: 'master' | 'worker', owner?: string) => store.panes.create({ projectId, kind: 'agent', title: role, rect: { x: 0, y: 0, w: 1, h: 1 }, ...(owner && { ownerPaneId: owner }), config: { agent: 'claude', role, permissionMode: 'auto' } }) as AgentPane;
  const lead = mk('master');
  const worker = mk('worker', lead.id);
  const holds: string[] = [];
  const notices: string[] = [];
  const topics: string[] = [];
  const tt = new TaskTokens({ store, router: { broadcast: (t: string) => void topics.push(t) } as never, charterOf: () => charter(budget), hold: (_id, label) => holds.push(label), notice: (_id, t) => notices.push(t), now: () => 1000 });
  const end = (id: string, tokens: number) => tt.onAgentEvent(id, { type: 'turn.end', reason: 'completed', lastText: '', usage: { input_tokens: tokens, output_tokens: 0 } });
  return { store, projectId, lead, worker, tt, holds, notices, topics, end };
}

describe('TaskTokens', () => {
  it('adds the lead and its workers in the lead turn and records task.tokens at its end', () => {
    const { store, projectId, lead, worker, tt, end, topics } = setup();
    end(worker.id, 999); // no task yet: ignored
    tt.onAgentEvent(lead.id, { type: 'status', status: 'working' });
    end(worker.id, 1000);
    expect(tt.info(lead.id)).toEqual({ tokens: 1000, active: true, from: 1000 });
    end(lead.id, 500);
    expect(tt.info(lead.id)).toEqual({ tokens: 1500, active: false, from: 1000 });
    expect(store.events.list(projectId, { kinds: ['task.tokens'] })[0]?.data).toEqual({ tokens: 1500 });
    expect(topics).toContain('team.tokens');
  });
  it('warns at 80% and holds at 100%; +50% raises the budget', () => {
    const { lead, worker, tt, end, holds, notices } = setup(10_000);
    tt.onAgentEvent(lead.id, { type: 'status', status: 'working' });
    end(worker.id, 8000);
    expect(notices[0]).toContain('80%');
    expect(holds).toEqual([]);
    end(worker.id, 2000);
    expect(holds).toEqual(['10 mil de 10 mil tokens']);
    tt.extend(lead.id);
    expect(tt.info(lead.id)).toMatchObject({ tokens: 10_000, budget: 15_000 });
    end(worker.id, 1000);
    expect(holds).toHaveLength(1);
  });
  it('a task with no reported tokens shows null', () => {
    const { lead, tt } = setup();
    tt.onAgentEvent(lead.id, { type: 'status', status: 'working' });
    tt.onAgentEvent(lead.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    expect(tt.info(lead.id)).toMatchObject({ tokens: null, active: false });
    tt.forget(lead.id);
    expect(tt.info(lead.id)).toBeUndefined();
  });
});
