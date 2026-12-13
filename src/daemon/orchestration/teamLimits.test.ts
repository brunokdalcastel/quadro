import { describe, expect, it } from 'vitest';
import type { AgentEvent, MessageFrom, Pane, TeamHold, TeamLimit } from '../../shared/types.js';
import type { UsageEntry, UsageWindow } from '../../shared/usage.js';
import type { AgentManager } from '../agents/agentManager.js';
import { nullLogger } from '../log.js';
import { RpcRouter } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createStore, type Store } from '../store/index.js';
import { readHeldQueue } from './leadQueue.js';
import { evaluateHold, limitLabel, readHold, TeamLimitError, TeamLimitGuard, teamOf, windowUsed } from './teamLimits.js';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const limit: TeamLimit = { agent: 'claude', windowId: 'five_hour', threshold: 0.8 };
const win = (used: number, resetsAt = S + 3600): UsageWindow => ({ id: 'five_hour', label: '5 h', used, resetsAt });
const held = (extra: Partial<TeamHold> = {}): TeamHold => ({ held: true, windowId: 'five_hour', resetsAt: S + 3600, ...extra });

describe('evaluateHold', () => {
  it('holds when the window crosses the threshold', () => {
    expect(evaluateHold(limit, [win(0.79)], undefined, NOW)).toBe('none');
    expect(evaluateHold(limit, [win(0.8)], undefined, NOW)).toBe('hold');
    expect(evaluateHold(limit, [win(0.95)], undefined, NOW)).toBe('hold');
    expect(evaluateHold(limit, [{ ...win(0.95), id: 'seven_day' }], undefined, NOW)).toBe('none'); // another window
    expect(evaluateHold(limit, [], undefined, NOW)).toBe('none');
  });

  it('stays held until the window renews, then releases', () => {
    expect(evaluateHold(limit, [win(0.9)], held(), NOW)).toBe('none');
    expect(evaluateHold(limit, [win(0.1, S + 18_000)], held(), NOW)).toBe('release'); // new usage under the limit
    expect(evaluateHold(limit, [win(0.9)], held({ resetsAt: S - 1 }), NOW)).toBe('release'); // reset time passed
    expect(evaluateHold(limit, [], held({ resetsAt: undefined }), NOW)).toBe('none');
  });

  it('a window whose reset time passed counts as empty', () => {
    expect(windowUsed(win(0.99, S - 10), NOW)).toBe(0);
    expect(evaluateHold(limit, [win(0.99, S - 10)], undefined, NOW)).toBe('none');
  });

  it('a release by the user does not hold again in the same window', () => {
    const released: TeamHold = { held: false, windowId: 'five_hour', released: { until: S + 3600 } };
    expect(evaluateHold(limit, [win(0.95)], released, NOW)).toBe('none');
    expect(evaluateHold(limit, [win(0.95, S + 3600 + 18_000)], released, NOW + 3601_000)).toBe('hold'); // next window
    // Without a reset time the release lasts while usage stays over the limit.
    expect(evaluateHold(limit, [win(0.95)], { held: false, windowId: 'five_hour', released: {} }, NOW)).toBe('none');
  });

  it('labels the limit', () => {
    expect(limitLabel(limit, win(0.9))).toBe('Claude 5 h ≥ 80%');
    expect(limitLabel({ agent: 'codex', windowId: 'primary', threshold: 0.5 }, undefined)).toBe('Codex primary ≥ 50%');
  });
});

/** Just enough of AgentManager for the guard. */
class FakeAgents {
  readonly status = new Map<string, string>();
  readonly sent: { paneId: string; text: string; from: MessageFrom | undefined }[] = [];
  readonly notices: { paneId: string; text: string }[] = [];
  private readonly listeners = new Set<(paneId: string, e: AgentEvent) => void>();
  onEvent(fn: (paneId: string, e: AgentEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  isRunning(id: string) {
    return this.status.has(id);
  }
  state(id: string) {
    return { status: this.status.get(id) ?? 'exited', lastText: '', pendingApprovals: [] };
  }
  async start(id: string) {
    this.status.set(id, 'idle');
    return this.state(id);
  }
  async send(id: string, text: string, _i?: unknown, from?: MessageFrom) {
    this.sent.push({ paneId: id, text, from });
    this.status.set(id, 'working');
  }
  notice(paneId: string, text: string) {
    this.notices.push({ paneId, text });
  }
  finish(id: string) {
    this.status.set(id, 'idle');
    for (const l of this.listeners) l(id, { type: 'status', status: 'idle' });
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5));

function setup() {
  const store = createStore(openDb(':memory:'));
  const router = new RpcRouter(nullLogger);
  const topics: { topic: string; data: any }[] = [];
  router.addConnection({ send: (t) => topics.push(JSON.parse(t) as { topic: string; data: unknown }) });
  const agents = new FakeAgents();
  let entries: UsageEntry[] = [];
  let now = NOW;
  const reported: { paneId: string; kind: string }[] = [];
  const released: string[] = [];
  const delivered: string[] = [];
  const guard = new TeamLimitGuard({
    store,
    router,
    agents: agents as unknown as AgentManager,
    usage: { list: () => entries },
    log: nullLogger,
    report: (p, ev) => reported.push({ paneId: p.id, kind: ev.kind }),
    onRelease: (t) => released.push(t.id),
    onDeliver: (p) => delivered.push(p.id),
    now: () => now,
  });
  const projectId = store.projects.open('C:\\proj').id;
  const usage = (used: number, resetsAt = S + 3600) => {
    entries = [{ agent: 'claude', kind: 'quota', windows: [win(used, resetsAt)], updatedAt: now }];
    guard.evaluateAll();
  };
  const at = (ms: number) => {
    now = ms;
  };
  return { store, topics, agents, guard, projectId, usage, at, reported, released, delivered };
}

function addPane(store: Store, projectId: string, role: 'master' | 'worker' | 'solo' | 'coordinator', owner?: string, agent: 'claude' | 'antigravity' = 'claude'): Pane {
  return store.panes.create({
    projectId,
    kind: 'agent',
    title: role,
    rect: { x: 0, y: 0, w: 640, h: 520 },
    ...(owner && { ownerPaneId: owner }),
    config: { agent, role, permissionMode: 'auto' },
  });
}

describe('TeamLimitGuard', () => {
  it('teamOf: a worker belongs to its lead; solo panes have no team', () => {
    const { store, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id);
    const solo = addPane(store, projectId, 'solo');
    expect(teamOf(store, worker.id)?.id).toBe(lead.id);
    expect(teamOf(store, lead.id)?.id).toBe(lead.id);
    expect(teamOf(store, solo.id)).toBeUndefined();
  });

  it('crossing the limit holds the team: toast, notice, event for the coordinator, broadcast', () => {
    const { store, projectId, guard, usage, topics, agents, reported } = setup();
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id);
    guard.setLimit(lead.id, limit);
    usage(0.5);
    expect(guard.isHeld(worker.id)).toBe(false);
    usage(0.85);
    expect(guard.isHeld(lead.id)).toBe(true);
    expect(guard.isHeld(worker.id)).toBe(true); // the worker inherits its lead's team
    expect(readHold(store, lead.id)).toMatchObject({ held: true, label: 'Claude 5 h ≥ 80%', resetsAt: S + 3600 });
    expect(topics.some((t) => t.topic === 'notify' && t.data.message.includes('pausado pelo limite'))).toBe(true);
    expect(topics.some((t) => t.topic === 'team.hold' && t.data.held === true && t.data.teamId === lead.id)).toBe(true);
    expect(agents.notices.map((n) => n.paneId)).toEqual([lead.id]);
    expect(reported).toEqual([{ paneId: lead.id, kind: 'held' }]);
    usage(0.9); // already held: nothing new
    expect(reported).toHaveLength(1);
  });

  it('held messages wait; Liberar delivers them joined and does not hold again in the same window', async () => {
    const { store, projectId, guard, usage, agents, released, delivered } = setup();
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id);
    await agents.start(lead.id);
    await agents.start(worker.id);
    guard.setLimit(lead.id, limit);
    usage(0.9);
    const from: MessageFrom = { role: 'lead', paneId: lead.id, number: lead.number, title: lead.title, agent: 'claude' };
    expect(guard.enqueue(lead, 'do A')).toBe(1);
    expect(guard.enqueue(lead, 'do B')).toBe(2);
    guard.enqueue(worker, 'part 1', from);
    expect(guard.info(lead.id).queued.map((m) => m.text)).toEqual(['do A', 'do B']);
    agents.finish(lead.id); // idle while held: nothing goes out
    await tick();
    expect(agents.sent).toEqual([]);

    guard.release(worker.id); // from any pane of the team
    await tick();
    expect(guard.isHeld(lead.id)).toBe(false);
    expect(agents.sent).toEqual([
      { paneId: lead.id, text: 'do A\n\n---\n\ndo B', from: undefined },
      { paneId: worker.id, text: 'part 1', from },
    ]);
    expect(delivered).toEqual([worker.id]);
    expect(released).toEqual([lead.id]);
    expect(readHeldQueue(store.settings, projectId)).toEqual({});
    usage(0.95);
    expect(guard.isHeld(lead.id)).toBe(false);
  });

  it('releases by itself when the window renews (usage or reset time) and delivers', async () => {
    const { store, projectId, guard, usage, agents, at } = setup();
    const lead = addPane(store, projectId, 'master');
    await agents.start(lead.id);
    guard.setLimit(lead.id, limit);
    usage(0.9);
    guard.enqueue(lead, 'later');
    at(NOW + 3601_000); // the window's reset time passed with no new usage report (timer path)
    guard.evaluateAll();
    await tick();
    expect(guard.isHeld(lead.id)).toBe(false);
    expect(agents.sent.map((s) => s.text)).toEqual(['later']);
  });

  it('a busy pane gets its held messages at its next idle', async () => {
    const { store, projectId, guard, usage, agents } = setup();
    const lead = addPane(store, projectId, 'master');
    await agents.start(lead.id);
    agents.status.set(lead.id, 'working'); // the turn in progress is never interrupted
    guard.setLimit(lead.id, limit);
    usage(0.9);
    guard.enqueue(lead, 'next');
    guard.release(lead.id);
    await tick();
    expect(agents.sent).toEqual([]);
    agents.finish(lead.id);
    await tick();
    expect(agents.sent.map((s) => s.text)).toEqual(['next']);
  });

  it('limits only leads and the coordinator, never Antigravity; removing the limit releases', async () => {
    const { store, projectId, guard, usage } = setup();
    const solo = addPane(store, projectId, 'solo');
    const agy = addPane(store, projectId, 'master', undefined, 'antigravity');
    const coord = addPane(store, projectId, 'coordinator');
    expect(() => guard.setLimit(solo.id, limit)).toThrow(TeamLimitError);
    expect(() => guard.setLimit(agy.id, { ...limit, agent: 'antigravity' })).toThrow('Antigravity');
    expect(guard.info(agy.id)).toMatchObject({ teamId: agy.id, available: false, reason: 'Limite indisponível para Antigravity' });
    guard.setLimit(coord.id, limit);
    usage(0.9);
    expect(guard.isHeld(coord.id)).toBe(true);
    guard.setLimit(coord.id, null);
    expect(guard.isHeld(coord.id)).toBe(false);
    expect(guard.info(coord.id).limit).toBeNull();
  });

  it('forget drops the limit, hold and queue of a closed pane', () => {
    const { store, projectId, guard, usage } = setup();
    const lead = addPane(store, projectId, 'master');
    guard.setLimit(lead.id, limit);
    usage(0.9);
    guard.enqueue(lead, 'x');
    store.panes.delete(lead.id);
    guard.forget(lead.id);
    expect(readHold(store, lead.id)).toBeUndefined();
    expect(readHeldQueue(store.settings, projectId)).toEqual({});
  });
});

describe('TeamLimitGuard budget hold (0.10, G6)', () => {
  it('holds by budget, the quota never releases it, and Liberar +50% extends and releases', async () => {
    const extended: string[] = [];
    const store = createStore(openDb(':memory:'));
    const router = new RpcRouter(nullLogger);
    const topics: { topic: string; data: any }[] = [];
    router.addConnection({ send: (t) => topics.push(JSON.parse(t) as { topic: string; data: unknown }) });
    const agents = new FakeAgents();
    let entries: UsageEntry[] = [];
    const guard = new TeamLimitGuard({ store, router, agents: agents as unknown as AgentManager, usage: { list: () => entries }, log: nullLogger, extendBudget: (id) => extended.push(id), now: () => NOW });
    const projectId = store.projects.open('C:\\proj').id;
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id);
    guard.setLimit(lead.id, limit);
    guard.holdBudget(lead.id, '300 mil de 300 mil tokens');
    expect(readHold(store, lead.id)).toMatchObject({ held: true, reason: 'budget' });
    expect(guard.isHeld(worker.id)).toBe(true);
    const notice = topics.find((t) => t.topic === 'notify');
    expect(notice?.data.action).toEqual({ label: 'Liberar +50%', method: 'team.releaseBudget', paneId: lead.id });
    // Quota under the limit does not release a budget hold; removing the quota limit does not either.
    entries = [{ agent: 'claude', kind: 'quota', windows: [win(0.1)], updatedAt: NOW }];
    guard.evaluateAll();
    guard.setLimit(lead.id, null);
    expect(guard.isHeld(lead.id)).toBe(true);
    guard.enqueue(worker, 'next');
    guard.release(lead.id);
    expect(extended).toEqual([lead.id]);
    expect(readHold(store, lead.id)).toBeUndefined();
    expect(store.events.list(projectId, { kinds: ['team.released'] })[0]?.data).toMatchObject({ reason: 'budget' });
    await tick();
    expect(agents.sent.map((m) => m.text)).toEqual(['next']);
  });
});
