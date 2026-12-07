import { describe, expect, it } from 'vitest';
import type { AgentEvent, LeadEvent } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import { nullLogger } from '../log.js';
import { RpcRouter } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { ensureCoordinator } from './coordinator.js';
import { writeFollow } from './coordinatorTools.js';
import { addEvent, formatLeadMessage, LeadEventBatcher, LeadEvents, leadEventOf, SUMMARY_CHARS } from './leadEvents.js';

const ev = (n: number, kind: LeadEvent['kind'] = 'turn', text?: string): LeadEvent => ({
  paneId: `p${n}`,
  number: n,
  title: `Time ${n}`,
  agent: 'claude',
  kind,
  ...(text !== undefined && { text }),
  ts: n,
});

/** Manual clock: timers run only when `advance` passes them. */
function clock() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      timers = timers.filter((t) => t.id !== id);
    },
    advance(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const t of due) t.fn();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function batcher(opts: { busy?: () => boolean; fail?: () => boolean; max?: number } = {}) {
  const c = clock();
  const sent: { events: LeadEvent[]; more: number }[] = [];
  const b = new LeadEventBatcher({
    isBusy: opts.busy ?? (() => false),
    deliver: async (events, more) => {
      if (opts.fail?.()) throw new Error('down');
      sent.push({ events, more });
    },
    windowMs: 2000,
    ...(opts.max !== undefined && { max: opts.max }),
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
  });
  return { b, c, sent };
}

describe('leadEventOf', () => {
  it('reports completed turns with the start of the reply, on one line', () => {
    const long = `a\n${'x'.repeat(1000)}`;
    const r = leadEventOf({ type: 'turn.end', reason: 'completed', lastText: long });
    expect(r?.kind).toBe('turn');
    expect(r?.text?.length).toBe(SUMMARY_CHARS);
    expect(r?.text?.startsWith('a x')).toBe(true);
  });

  it('maps approval, error, exited and interrupted; ignores the rest', () => {
    expect(leadEventOf({ type: 'status', status: 'awaiting_approval' })?.kind).toBe('approval');
    expect(leadEventOf({ type: 'status', status: 'error', detail: 'boom' })).toEqual({ kind: 'error', text: 'boom' });
    expect(leadEventOf({ type: 'status', status: 'exited' })?.kind).toBe('exited');
    expect(leadEventOf({ type: 'turn.end', reason: 'interrupted', lastText: '' })?.kind).toBe('interrupted');
    expect(leadEventOf({ type: 'turn.end', reason: 'error', lastText: '' })).toBeUndefined();
    expect(leadEventOf({ type: 'status', status: 'working' })).toBeUndefined();
    expect(leadEventOf({ type: 'text.done', itemId: '1', text: 'x' })).toBeUndefined();
  });
});

describe('addEvent / formatLeadMessage', () => {
  it('keeps every finished turn but only the latest approval/error/exit per lead', () => {
    let l: LeadEvent[] = [];
    for (const e of [ev(1, 'turn', 'a'), ev(1, 'turn', 'b'), ev(1, 'approval'), ev(2, 'approval'), ev(1, 'approval')]) l = addEvent(l, e);
    expect(l.map((e) => `${e.number}:${e.kind}`)).toEqual(['1:turn', '1:turn', '2:approval', '1:approval']);
  });

  it('cites panes as [[painel:N]] and counts the rest', () => {
    const t = formatLeadMessage([ev(3, 'turn', 'feito'), ev(5, 'approval')], 4);
    expect(t).toContain('[[painel:3]] "Time 3" (claude) finished its turn. Its reply starts with: "feito"');
    expect(t).toContain('[[painel:5]]');
    expect(t).toContain('+4 more events');
    expect(t).toContain('not by the user');
  });
});

describe('LeadEventBatcher', () => {
  it('joins the events of a 2 s window into one message', async () => {
    const { b, c, sent } = batcher();
    b.push(ev(1));
    c.advance(1500);
    b.push(ev(2));
    expect(sent).toHaveLength(0);
    c.advance(500);
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.events.map((e) => e.number)).toEqual([1, 2]);
    // a later event opens a new window
    b.push(ev(3));
    c.advance(2000);
    await flush();
    expect(sent.map((s) => s.events.length)).toEqual([2, 1]);
  });

  it('holds events while the coordinator is busy and sends them when it is idle', async () => {
    let busy = true;
    const { b, c, sent } = batcher({ busy: () => busy });
    b.push(ev(1));
    c.advance(2000);
    b.push(ev(2));
    c.advance(2000);
    await flush();
    expect(sent).toHaveLength(0);
    expect(b.pending()).toBe(2);
    busy = false;
    b.coordinatorIdle();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.events.map((e) => e.number)).toEqual([1, 2]);
    expect(b.pending()).toBe(0);
  });

  it('idle during an open window waits for the window to close', async () => {
    const { b, c, sent } = batcher();
    b.push(ev(1));
    b.coordinatorIdle();
    await flush();
    expect(sent).toHaveLength(0);
    c.advance(2000);
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('sends at most 20 events per message (the newest) and counts the rest', async () => {
    const { b, c, sent } = batcher();
    for (let i = 1; i <= 25; i++) b.push(ev(i));
    c.advance(2000);
    await flush();
    expect(sent[0]?.events).toHaveLength(20);
    expect(sent[0]?.events[0]?.number).toBe(6);
    expect(sent[0]?.more).toBe(5);
  });

  it('puts the events back when delivery fails', async () => {
    let fail = true;
    const { b, c, sent } = batcher({ fail: () => fail });
    b.push(ev(1));
    c.advance(2000);
    await flush();
    expect(b.pending()).toBe(1);
    fail = false;
    b.coordinatorIdle();
    await flush();
    expect(sent[0]?.events.map((e) => e.number)).toEqual([1]);
  });

  it('drops everything after dispose', async () => {
    const { b, c, sent } = batcher();
    b.push(ev(1));
    b.dispose();
    c.advance(2000);
    b.push(ev(2));
    c.advance(2000);
    await flush();
    expect(sent).toHaveLength(0);
  });
});

/** Agents for LeadEvents: status per pane, listeners, and what the coordinator received. */
class FakeAgents {
  readonly status = new Map<string, string>();
  readonly auto: { paneId: string; event: Extract<AgentEvent, { type: 'lead.status' }> }[] = [];
  private readonly listeners = new Set<(paneId: string, e: AgentEvent) => void>();
  onEvent(fn: (paneId: string, e: AgentEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  isRunning(id: string) {
    return this.status.has(id);
  }
  state(id: string) {
    return { status: (this.status.get(id) ?? 'exited') as never, lastText: '', pendingApprovals: [] };
  }
  async start(id: string) {
    this.status.set(id, 'idle');
    return this.state(id);
  }
  async sendAuto(id: string, event: Extract<AgentEvent, { type: 'lead.status' }>) {
    this.auto.push({ paneId: id, event });
    this.status.set(id, 'working');
  }
  emit(id: string, e: AgentEvent) {
    if (e.type === 'status') this.status.set(id, e.status);
    for (const l of this.listeners) l(id, e);
  }
}

function wired() {
  const store = createStore(openDb(':memory:'));
  const router = new RpcRouter(nullLogger);
  const agents = new FakeAgents();
  const project = store.projects.open('C:\\proj');
  const coord = ensureCoordinator({ store, router, agents: { stop: async () => {} } }, project.id);
  const lead = (title: string) =>
    store.panes.create({ projectId: project.id, kind: 'agent', title, rect: { x: 0, y: 0, w: 10, h: 10 }, config: { agent: 'codex', role: 'master', permissionMode: 'ask' } });
  const le = new LeadEvents({ store, agents: agents as unknown as AgentManager, log: nullLogger, windowMs: 20 });
  return { store, agents, project, coord, lead, le };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('LeadEvents', () => {
  it('delivers events of followed leads only, starting the coordinator if needed', async () => {
    const { store, agents, project, coord, lead } = wired();
    const a = lead('A');
    const b = lead('B');
    writeFollow(store, project.id, { all: false, paneIds: [a.id] });
    agents.emit(a.id, { type: 'turn.end', reason: 'completed', lastText: 'pronto' });
    agents.emit(b.id, { type: 'turn.end', reason: 'completed', lastText: 'ignorado' });
    agents.emit(a.id, { type: 'status', status: 'idle' });
    await wait(60);
    expect(agents.auto).toHaveLength(1);
    expect(agents.auto[0]?.paneId).toBe(coord.id);
    expect(agents.auto[0]?.event.events.map((e) => [e.number, e.kind, e.text])).toEqual([[a.number, 'turn', 'pronto']]);
    expect(agents.auto[0]?.event.text).toContain(`[[painel:${a.number}]]`);
  });

  it('`all` follows every lead; held while the coordinator works, sent when it is idle', async () => {
    const { store, agents, project, coord, lead } = wired();
    const a = lead('A');
    writeFollow(store, project.id, { all: true, paneIds: [] });
    agents.status.set(coord.id, 'working');
    agents.emit(a.id, { type: 'status', status: 'awaiting_approval' });
    await wait(60);
    expect(agents.auto).toHaveLength(0);
    agents.emit(coord.id, { type: 'status', status: 'idle' });
    await wait(10);
    expect(agents.auto.map((x) => x.event.events[0]?.kind)).toEqual(['approval']);
  });

  it('drops closed panes and "exited" of a lead that runs again', async () => {
    const { store, agents, project, lead } = wired();
    const a = lead('A');
    const b = lead('B');
    writeFollow(store, project.id, { all: true, paneIds: [] });
    agents.emit(a.id, { type: 'status', status: 'exited' });
    agents.status.set(a.id, 'idle'); // restarted (e.g. CLI switch)
    agents.emit(b.id, { type: 'turn.end', reason: 'completed', lastText: 'x' });
    store.panes.delete(b.id);
    await wait(60);
    expect(agents.auto).toHaveLength(0);
  });

  it('stops after dispose', async () => {
    const { store, agents, project, lead, le } = wired();
    const a = lead('A');
    writeFollow(store, project.id, { all: true, paneIds: [] });
    agents.emit(a.id, { type: 'status', status: 'error', detail: 'x' });
    le.dispose();
    await wait(60);
    expect(agents.auto).toHaveLength(0);
  });
});

describe('quota and held events (B3, B4)', () => {
  it('a turn-ending quota error becomes a quota event; other errors do not', () => {
    expect(leadEventOf({ type: 'error', message: 'usage limit reached', reason: 'quota', resetsAt: 1_800_000_000 })).toEqual({ kind: 'quota', text: 'usage limit reached', resetsAt: 1_800_000_000 });
    expect(leadEventOf({ type: 'error', message: 'boom' })).toBeUndefined();
  });

  it('only the latest quota/held event per lead is kept', () => {
    const list = addEvent(addEvent([ev(1, 'quota', 'a')], ev(1, 'quota', 'b')), ev(1, 'held', 'x'));
    expect(list.map((e) => `${e.kind}:${e.text}`)).toEqual(['quota:b', 'held:x']);
  });

  it('the coordinator is told what it can do, in English, and that Quadro does not switch CLIs', () => {
    const d = new Date(2026, 10, 26, 15, 5);
    const text = formatLeadMessage([{ ...ev(3, 'quota'), resetsAt: d.getTime() / 1000 }, { ...ev(4, 'held', 'Claude 5 h ≥ 80%') }], 0);
    expect(text).toContain('hit the Claude usage limit (resets at 15:05)');
    expect(text).toContain('configure_team_lead / spawn_worker with a different agent');
    expect(text).toContain('Quadro will not switch CLIs on its own.');
    expect(text).toContain('was paused by its quota limit (Claude 5 h ≥ 80%)');
  });
});
