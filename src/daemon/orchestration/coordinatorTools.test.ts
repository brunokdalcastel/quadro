import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentId, MessageFrom, Pane } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import { nullLogger } from '../log.js';
import type { PtyManager } from '../pty/ptyManager.js';
import { RpcRouter } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createStore, type Store } from '../store/index.js';
import { coordinatorHistory, ensureCoordinator, newConversation, resumeConversation } from './coordinator.js';
import { CoordinatorTools, isFollowed, readFollow, readSuggestions } from './coordinatorTools.js';
import { Orchestrator, OrchestratorError } from './orchestrator.js';
import { readLeadQueue } from './leadQueue.js';
import { readPendingConfig } from './pendingConfig.js';
import { WaitRegistry } from './waits.js';

/** Just enough of AgentManager: agents become idle on start and work until `finish`. */
class FakeAgents {
  readonly status = new Map<string, string>();
  readonly sent: { paneId: string; text: string }[] = [];
  /** Sender of each `sent` entry (same index); undefined = the user. */
  readonly senders: (MessageFrom | undefined)[] = [];
  readonly switched: { paneId: string; agent: AgentId; model: string | undefined; mode: string | undefined }[] = [];
  readonly interrupted: string[] = [];
  /** Last message per pane, as AgentManager.state reports it. */
  readonly lastTexts = new Map<string, string>();
  private readonly listeners = new Set<(paneId: string, e: AgentEvent) => void>();
  catalog: Record<string, string[]> = { claude: ['opus', 'sonnet'], codex: ['gpt-x'], agy: [] };

  constructor(private readonly store: Store) {}

  onEvent(fn: (paneId: string, e: AgentEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  isRunning(id: string) {
    return this.status.has(id);
  }
  state(id: string) {
    return { status: this.status.get(id) ?? 'exited', lastText: this.lastTexts.get(id) ?? '', pendingApprovals: [] };
  }
  async start(id: string) {
    this.status.set(id, 'idle');
    return this.state(id);
  }
  async send(id: string, text: string, _images?: unknown, from?: MessageFrom) {
    if (!this.status.has(id)) throw new Error('agent is not running');
    this.sent.push({ paneId: id, text });
    this.senders.push(from);
    this.status.set(id, 'working');
  }
  async interrupt(id: string) {
    this.interrupted.push(id);
    this.finish(id);
  }
  async stop(id: string) {
    this.status.delete(id);
  }
  async switchAgent(id: string, agent: AgentId, model: string | undefined, mode?: string) {
    this.switched.push({ paneId: id, agent, model, mode });
    const p = this.store.panes.get(id) as Extract<Pane, { kind: 'agent' }>;
    const { model: _m, ...rest } = p.config;
    const updated = this.store.panes.update(id, { config: { ...rest, agent, ...(model && { model }), ...(mode && { permissionMode: mode }) } }) as Pane;
    await this.start(id);
    return updated;
  }
  async models(kind: string) {
    return this.catalog[kind] ?? [];
  }
  /** The turn ends: status idle, as the harnesses report it. */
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
  const agents = new FakeAgents(store);
  const pty = { close: async () => {}, isAlive: () => false, readLines: async () => undefined } as unknown as PtyManager;
  const waits = new WaitRegistry(() => false);
  const am = agents as unknown as AgentManager;
  const orchestrator = new Orchestrator({ store, router, pty, agents: am, waits, log: nullLogger });
  const tools = new CoordinatorTools({ store, router, agents: am, orchestrator, log: nullLogger });
  const projectId = store.projects.open('C:\\proj').id;
  const coord = ensureCoordinator({ store, router, agents: am }, projectId);
  const caller = { paneId: coord.id, role: 'coordinator' as const };
  const call = (name: string, args: Record<string, unknown> = {}) => tools.call(name, caller, args) as Promise<any>;
  return { store, router, topics, agents, tools, projectId, coord, caller, call, am, orchestrator };
}

function addPane(store: Store, projectId: string, role: 'master' | 'worker' | 'solo', owner?: string, x = 5000): Pane {
  return store.panes.create({
    projectId,
    kind: 'agent',
    title: role,
    rect: { x, y: 5000, w: 640, h: 520 },
    ...(owner && { ownerPaneId: owner }),
    config: { agent: 'claude', role, permissionMode: 'ask' },
  });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof OrchestratorError ? e.code : `other: ${String(e)}`;
  }
  return 'ok';
}

describe('CoordinatorTools: access and scope', () => {
  it('only answers the coordinator role', async () => {
    const { tools, coord } = setup();
    expect(await code(tools.call('list_teams', { paneId: coord.id, role: 'master' }, {}))).toBe('FORBIDDEN');
    expect(await code(tools.call('spawn_worker', { paneId: coord.id, role: 'coordinator' }, {}))).toBe('NOT_FOUND');
  });

  it('validates the arguments', async () => {
    const { call } = setup();
    expect(await code(call('create_team_lead', {}))).toBe('BAD_REQUEST');
    expect(await code(call('configure_team_lead', { leadId: '1' }))).toBe('BAD_REQUEST'); // nothing to change
    expect(await code(call('interrupt_panes', { paneIds: Array.from({ length: 11 }, (_, i) => String(i)) }))).toBe('BAD_REQUEST');
    expect(await code(call('suggest_next_actions', { suggestions: Array.from({ length: 5 }, () => ({ label: 'a', prompt: 'b' })) }))).toBe('BAD_REQUEST');
  });

  it('never reaches panes of another project or hidden panes', async () => {
    const { store, call, coord } = setup();
    const other = store.projects.open('C:\\other').id;
    const foreign = addPane(store, other, 'master');
    expect(await code(call('send_message', { leadId: foreign.id, message: 'hi' }))).toBe('NOT_FOUND');
    expect(await code(call('rename_panes', { items: [{ paneId: coord.id, title: 'x' }] }))).toBe('ok');
    const r = await call('rename_panes', { items: [{ paneId: coord.id, title: 'x' }] });
    expect(r.results[0].renamed).toBe(false); // itself (hidden) is not a canvas pane
  });
});

describe('create_team_lead', () => {
  it('refuses an unknown model before creating anything', async () => {
    const { store, call, projectId } = setup();
    expect(await code(call('create_team_lead', { prompt: 'do it', model: 'nope' }))).toBe('BAD_REQUEST');
    expect(store.panes.listVisible(projectId)).toHaveLength(0);
  });

  it('accepts any model when the catalog cannot be read', async () => {
    const { call } = setup();
    const r = await call('create_team_lead', { prompt: 'x', agent: 'agy', model: 'whatever' });
    expect(r.agent).toBe('antigravity');
  });

  it('creates a started lead, delivers the prompt and places teams in a grid', async () => {
    const { store, call, agents, coord } = setup();
    const a = await call('create_team_lead', { prompt: 'build A', title: 'Time A', model: 'opus' });
    const b = await call('create_team_lead', { prompt: 'build B' });
    expect(a).toMatchObject({ number: 1, title: 'Time A', agent: 'claude', delivered: true });
    const pa = store.panes.get(a.leadId) as Extract<Pane, { kind: 'agent' }>;
    expect(pa.config).toMatchObject({ role: 'master', model: 'opus', permissionMode: coord.config.permissionMode });
    expect(pa.hidden).toBeFalsy();
    expect(agents.sent.map((s) => s.text)).toEqual(['build A', 'build B']);
    expect(b.rect.x).toBeGreaterThan(a.rect.x + 1900); // next slot, room left for A's workers
  });
});

describe('message sender', () => {
  it('stamps messages from the coordinator, also when a queued one is delivered later', async () => {
    const { store, call, agents, projectId, coord } = setup();
    const lead = addPane(store, projectId, 'master');
    await call('send_message', { leadId: lead.id, message: 'first' });
    await call('send_message', { leadId: lead.id, message: 'queued' });
    agents.finish(lead.id);
    await tick();
    const expected = { role: 'coordinator', paneId: coord.id, number: 0, title: 'Coordenador', agent: 'claude' };
    expect(agents.senders).toEqual([expected, expected]);
  });

  it('stamps the first prompt of a new team lead', async () => {
    const { call, agents, coord } = setup();
    await call('create_team_lead', { agent: 'claude', prompt: 'build it' });
    expect(agents.senders).toEqual([expect.objectContaining({ role: 'coordinator', paneId: coord.id })]);
  });

  it('stamps what a lead sends its workers', async () => {
    const { store, agents, projectId, am, router } = setup();
    const lead = addPane(store, projectId, 'master');
    const pty = { close: async () => {}, isAlive: () => false, readLines: async () => undefined } as unknown as PtyManager;
    const orch = new Orchestrator({ store, router, pty, agents: am, waits: new WaitRegistry(() => false), log: nullLogger });
    const master = { paneId: lead.id, role: 'master' as const };
    const { workerId } = (await orch.call('spawn_worker', master, { agent: 'claude', prompt: 'task' })) as { workerId: string };
    agents.finish(workerId);
    await orch.call('send_to_worker', master, { workerId, message: 'more' });
    const expected = { role: 'lead', paneId: lead.id, number: lead.number, title: 'master', agent: 'claude' };
    expect(agents.senders).toEqual([expected, expected]);
  });
});

describe('send_message', () => {
  it('only goes to team leads', async () => {
    const { store, call, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id, 6000);
    expect(await code(call('send_message', { leadId: String(worker.number), message: 'x' }))).toBe('BAD_REQUEST');
  });

  it('starts a stopped lead and sends', async () => {
    const { store, call, agents, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    expect(await call('send_message', { leadId: String(lead.number), message: 'hello' })).toMatchObject({ sent: true });
    expect(agents.sent).toEqual([{ paneId: lead.id, text: 'hello' }]);
  });

  it('queues while the lead works and delivers the queue (joined) when it is idle', async () => {
    const { store, call, agents, tools, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    await call('send_message', { leadId: lead.id, message: 'first' });
    expect(await call('send_message', { leadId: lead.id, message: 'second' })).toMatchObject({ queued: true, position: 1 });
    expect(await call('send_message', { leadId: lead.id, message: 'third' })).toMatchObject({ queued: true, position: 2 });
    expect(tools.queued(lead.id)).toBe(2);
    agents.finish(lead.id);
    await tick();
    expect(tools.queued(lead.id)).toBe(0);
    expect(agents.sent.at(-1)?.text).toBe('second\n\n---\n\nthird');
  });

  it('keeps the queue in settings: a new daemon delivers it when the lead is idle again', async () => {
    const { store, call, agents, router, am, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    await call('send_message', { leadId: lead.id, message: 'first' });
    await call('send_message', { leadId: lead.id, message: 'after restart' });
    expect(readLeadQueue(store.settings, projectId)).toEqual({ [lead.id]: ['after restart'] });
    // "restart": the lead stops, a fresh CoordinatorTools reads the same store
    await agents.stop(lead.id);
    const pty = { close: async () => {}, isAlive: () => false, readLines: async () => undefined } as unknown as PtyManager;
    const orch = new Orchestrator({ store, router, pty, agents: am, waits: new WaitRegistry(() => false), log: nullLogger });
    const again = new CoordinatorTools({ store, router, agents: am, orchestrator: orch, log: nullLogger });
    expect(again.queued(lead.id)).toBe(1);
    await agents.start(lead.id);
    agents.finish(lead.id);
    await tick();
    expect(again.queued(lead.id)).toBe(0);
    expect(agents.sent.filter((s) => s.text === 'after restart')).toHaveLength(1);
  });

  it('closing a lead drops its queue', async () => {
    const { store, call, agents, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    await call('send_message', { leadId: lead.id, message: 'first' });
    await call('send_message', { leadId: lead.id, message: 'never' });
    agents.status.set(lead.id, 'idle');
    expect(await call('close_panes', { paneIds: [lead.id] })).toMatchObject({ results: [{ closed: true }] });
    expect(readLeadQueue(store.settings, projectId)).toEqual({});
  });
});

describe('configure_team_lead', () => {
  it('applies at once when idle, keeping the model on the same CLI', async () => {
    const { store, call, agents, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    store.panes.update(lead.id, { config: { agent: 'claude', role: 'master', permissionMode: 'ask', model: 'sonnet' } });
    const r = await call('configure_team_lead', { leadId: lead.id, permissionMode: 'acceptEdits' });
    expect(r).toMatchObject({ applied: true, model: 'sonnet', permissionMode: 'acceptEdits' });
    expect(agents.switched).toEqual([{ paneId: lead.id, agent: 'claude', model: 'sonnet', mode: 'acceptEdits' }]);
  });

  it('checks the model of the new CLI', async () => {
    const { store, call, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    expect(await code(call('configure_team_lead', { leadId: lead.id, agent: 'codex', model: 'opus' }))).toBe('BAD_REQUEST');
  });

  it('waits for the end of the turn when the lead is working', async () => {
    const { store, call, agents, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    await call('send_message', { leadId: lead.id, message: 'work' });
    expect(await call('configure_team_lead', { leadId: lead.id, agent: 'codex' })).toMatchObject({ pending: true });
    expect(agents.switched).toHaveLength(0);
    agents.finish(lead.id);
    await tick();
    expect(agents.switched).toEqual([{ paneId: lead.id, agent: 'codex', model: undefined, mode: undefined }]);
  });

  it('keeps the pending config across a new CoordinatorTools on the same settings (daemon restart)', async () => {
    const { store, router, call, agents, projectId, orchestrator } = setup();
    const lead = addPane(store, projectId, 'master');
    await call('send_message', { leadId: lead.id, message: 'work' });
    await call('configure_team_lead', { leadId: lead.id, agent: 'codex' });
    expect(readPendingConfig(store.settings, projectId, lead.id)).toEqual({ agent: 'codex' });
    const fresh = new FakeAgents(store);
    fresh.status.set(lead.id, 'working');
    new CoordinatorTools({ store, router, agents: fresh as unknown as AgentManager, orchestrator, log: nullLogger });
    fresh.finish(lead.id);
    await tick();
    expect(fresh.switched).toEqual([{ paneId: lead.id, agent: 'codex', model: undefined, mode: undefined }]);
    expect(agents.switched).toHaveLength(0);
    expect(readPendingConfig(store.settings, projectId, lead.id)).toBeUndefined();
  });
});

describe('interrupt, close, rename, focus', () => {
  it('interrupts working agents and reports the others', async () => {
    const { store, call, agents, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    const idle = addPane(store, projectId, 'solo', undefined, 9000);
    await call('send_message', { leadId: lead.id, message: 'go' });
    const r = await call('interrupt_panes', { paneIds: [lead.id, idle.id] });
    expect(r.results.map((x: any) => x.interrupted)).toEqual([true, false]);
    expect(agents.interrupted).toEqual([lead.id]);
  });

  it('refuses to close working panes; includeTeam closes the whole team', async () => {
    const { store, call, agents, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    const w1 = addPane(store, projectId, 'worker', lead.id, 6000);
    const w2 = addPane(store, projectId, 'worker', lead.id, 7000);
    await agents.start(w1.id);
    await agents.send(w1.id, 'busy');
    let r = await call('close_panes', { paneIds: [lead.id], includeTeam: true });
    expect(r.results[0]).toMatchObject({ closed: false });
    expect(store.panes.listVisible(projectId)).toHaveLength(3);
    agents.finish(w1.id);
    r = await call('close_panes', { paneIds: [lead.id], includeTeam: true });
    expect(r.results[0]).toMatchObject({ closed: true, teamClosed: 2 });
    expect(store.panes.listVisible(projectId)).toHaveLength(0);
    expect(store.panes.get(w2.id)).toBeUndefined();
  });

  it('renames and asks the UI to show a team', async () => {
    const { store, call, topics, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    const w = addPane(store, projectId, 'worker', lead.id, 6000);
    const r = await call('rename_panes', { items: [{ paneId: String(lead.number), title: 'Time OS' }] });
    expect(r.results[0]).toMatchObject({ renamed: true, title: 'Time OS' });
    await call('focus_panes', { paneIds: [lead.id], includeTeam: true });
    const focus = topics.find((t) => t.topic === 'pane.focus');
    expect(focus?.data).toEqual({ projectId, paneIds: [lead.id, w.id] });
  });
});

describe('list_teams', () => {
  it('lists each lead with its team tree', async () => {
    const { store, call, projectId } = setup();
    const lead = addPane(store, projectId, 'master');
    const w = addPane(store, projectId, 'worker', lead.id, 6000);
    const term = store.panes.create({ projectId, kind: 'note', title: 'n', rect: { x: 8000, y: 0, w: 10, h: 10 }, ownerPaneId: w.id, config: {} });
    addPane(store, projectId, 'solo', undefined, 9000);
    const r = await call('list_teams');
    expect(r.teams).toHaveLength(1);
    expect(r.teams[0]).toMatchObject({ id: lead.id, agent: 'claude', status: 'exited', permissionMode: 'ask' });
    expect(r.teams[0].members.map((m: any) => m.id)).toEqual([w.id, term.id]);
  });
});

describe('follows and suggestions', () => {
  it('subscribes and unsubscribes leads; all covers future leads', async () => {
    const { store, call, projectId } = setup();
    const a = addPane(store, projectId, 'master');
    const b = addPane(store, projectId, 'master', undefined, 9000);
    expect(await call('subscribe_pane_events', { paneIds: [a.id, String(b.number)] })).toEqual({ all: false, following: [a.number, b.number] });
    expect(await call('unsubscribe_pane_events', { paneIds: [a.id] })).toEqual({ all: false, following: [b.number] });
    expect(isFollowed(store, projectId, a.id)).toBe(false);
    await call('subscribe_pane_events', { all: true });
    expect(isFollowed(store, projectId, 'future-lead')).toBe(true);
    await call('unsubscribe_pane_events', { all: true });
    expect(readFollow(store, projectId)).toEqual({ all: false, paneIds: [] });
  });

  it('stores and broadcasts suggestions; an empty list clears them', async () => {
    const { store, call, topics, projectId } = setup();
    await call('suggest_next_actions', { suggestions: [{ label: 'Status', prompt: 'O que está rodando?' }] });
    expect(readSuggestions(store, projectId)).toEqual([{ label: 'Status', prompt: 'O que está rodando?' }]);
    expect(topics.filter((t) => t.topic === 'coordinator.suggestions').at(-1)?.data.suggestions).toHaveLength(1);
    await call('suggest_next_actions', { suggestions: [] });
    expect(readSuggestions(store, projectId)).toEqual([]);
  });

  it('follows belong to the conversation: a new one starts empty, resuming brings them back', async () => {
    const { store, router, call, projectId, coord, am } = setup();
    const a = addPane(store, projectId, 'master');
    await call('subscribe_pane_events', { paneIds: [a.id] });
    await call('suggest_next_actions', { suggestions: [{ label: 'x', prompt: 'y' }] });
    store.panes.update(coord.id, { config: { ...coord.config, sessionId: 's1' } });
    const deps = { store, router, agents: am };
    await newConversation(deps, projectId);
    expect(readFollow(store, projectId).paneIds).toEqual([]);
    expect(readSuggestions(store, projectId)).toEqual([]);
    expect(coordinatorHistory(store, projectId)[0]?.follow).toEqual({ all: false, paneIds: [a.id] });
    await resumeConversation(deps, projectId, 's1');
    expect(readFollow(store, projectId).paneIds).toEqual([a.id]);
  });
});

describe('team quota holds (B3)', () => {
  function heldSetup() {
    const store = createStore(openDb(':memory:'));
    const router = new RpcRouter(nullLogger);
    const agents = new FakeAgents(store);
    const am = agents as unknown as AgentManager;
    const heldIds = new Set<string>();
    const enqueued: { paneId: string; text: string; from: MessageFrom | undefined }[] = [];
    const guard = {
      isHeld: (id: string) => {
        const p = store.panes.get(id);
        return heldIds.has(id) || (p?.ownerPaneId !== undefined && heldIds.has(p.ownerPaneId));
      },
      enqueue: (p: Pane, text: string, from?: MessageFrom) => enqueued.push({ paneId: p.id, text, from }),
    };
    const orchestrator = new Orchestrator({ store, router, pty: {} as PtyManager, agents: am, waits: new WaitRegistry(() => false), log: nullLogger, guard });
    const tools = new CoordinatorTools({ store, router, agents: am, orchestrator, log: nullLogger, guard });
    const projectId = store.projects.open('C:\\proj').id;
    const coord = ensureCoordinator({ store, router, agents: am }, projectId);
    const caller = { paneId: coord.id, role: 'coordinator' as const };
    const call = (name: string, args: Record<string, unknown> = {}) => tools.call(name, caller, args) as Promise<any>;
    return { store, projectId, agents, heldIds, enqueued, orchestrator, tools, call };
  }

  it('send_message to a held lead is queued with the reason and waits for the release', async () => {
    const { store, projectId, agents, heldIds, call, tools } = heldSetup();
    const lead = addPane(store, projectId, 'master');
    await agents.start(lead.id);
    heldIds.add(lead.id);
    expect(await call('send_message', { leadId: lead.id, message: 'go' })).toMatchObject({ queued: true, position: 1, reason: 'quota limit' });
    agents.finish(lead.id); // idle, but held: not flushed
    await tick();
    expect(agents.sent).toEqual([]);
    heldIds.delete(lead.id);
    tools.flushLater(lead.id);
    await tick();
    expect(agents.sent.map((s) => s.text)).toEqual(['go']);
    expect(readLeadQueue(store.settings, projectId)).toEqual({});
  });

  it('a held lead cannot spawn workers and its messages to workers are queued', async () => {
    const { store, projectId, agents, heldIds, orchestrator, enqueued } = heldSetup();
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id);
    await agents.start(worker.id);
    heldIds.add(lead.id);
    const caller = { paneId: lead.id, role: 'master' as const };
    expect(await code(orchestrator.call('spawn_worker', caller, { agent: 'claude', prompt: 'x' }))).toBe('QUOTA_HOLD');
    expect(await orchestrator.call('send_to_worker', caller, { workerId: worker.id, message: 'part 2' })).toMatchObject({ workerId: worker.id, held: true });
    expect(enqueued).toEqual([{ paneId: worker.id, text: 'part 2', from: expect.objectContaining({ role: 'lead', paneId: lead.id }) }]);
    expect(agents.sent).toEqual([]);
  });

  it('a worker that hit its usage limit is reported to its lead with what to do', async () => {
    const { store, projectId, agents, orchestrator } = heldSetup();
    const lead = addPane(store, projectId, 'master');
    const worker = addPane(store, projectId, 'worker', lead.id);
    await agents.start(worker.id);
    const emit = (e: AgentEvent) => {
      for (const l of (agents as unknown as { listeners: Set<(id: string, e: AgentEvent) => void> }).listeners) l(worker.id, e);
    };
    emit({ type: 'error', message: 'usage limit reached', reason: 'quota', resetsAt: 1_800_000_000 });
    const r = (await orchestrator.call('read_worker_output', { paneId: lead.id, role: 'master' }, { workerId: worker.id })) as any;
    expect(r.quota.resetsAt).toBe(new Date(1_800_000_000_000).toISOString());
    expect(r.quota.hint).toContain('hit the Claude usage limit');
    emit({ type: 'user', text: 'try again' });
    const r2 = (await orchestrator.call('read_worker_output', { paneId: lead.id, role: 'master' }, { workerId: worker.id })) as any;
    expect(r2.quota).toBeUndefined();
  });
});

describe('model reads are capped at 16 KB (0.9 E3)', () => {
  const KB = 1024;
  const long = (n: number) => 'x'.repeat(n);
  const bytes = (items: { text: string }[]) => items.reduce((n, it) => n + Buffer.byteLength(it.text), 0);

  function team() {
    const env = setup();
    const lead = addPane(env.store, env.projectId, 'master');
    const worker = addPane(env.store, env.projectId, 'worker', lead.id);
    const master = { paneId: lead.id, role: 'master' as const };
    const callM = (name: string, args: Record<string, unknown>) => env.orchestrator.call(name, master, args) as Promise<any>;
    return { ...env, lead, worker, callM };
  }

  it('a 40 KB last message comes back as 16 KB with lastTextTruncated and a cursor to read it whole', async () => {
    const { store, agents, worker, callM } = team();
    const text = long(40 * KB);
    store.transcript.append(worker.id, [
      { kind: 'user', text: 'go' },
      { kind: 'text', text },
      { kind: 'turn.end', text },
    ]);
    agents.lastTexts.set(worker.id, text);
    await agents.start(worker.id);
    const r = await callM('wait_for_worker', { workerId: worker.id, timeoutMs: 0 });
    expect(Buffer.byteLength(r.lastText)).toBe(16 * KB);
    expect(r.lastTextTruncated).toBe(true);
    expect(r.lastTextCursor).toBe(2);
    const whole = await callM('read_worker_output', { workerId: worker.id, sinceCursor: r.lastTextCursor, maxBytes: 65536 });
    expect(whole.items).toHaveLength(1);
    expect(whole.items[0].text).toBe(text);
  });

  it('a short last message is not flagged', async () => {
    const { agents, worker, callM } = team();
    agents.lastTexts.set(worker.id, 'done');
    await agents.start(worker.id);
    const r = await callM('wait_for_worker', { workerId: worker.id, timeoutMs: 0 });
    expect(r.lastText).toBe('done');
    expect(r.lastTextTruncated).toBeUndefined();
    expect(r.lastTextCursor).toBeUndefined();
  });

  it('read_worker_output and read_pane default to 16 KB and accept maxBytes up to 64 KB', async () => {
    const { store, worker, callM, call } = team();
    store.transcript.append(worker.id, Array.from({ length: 10 }, (_, i) => ({ kind: 'text', text: `${i}${long(8 * KB)}` })));
    const small = await callM('read_worker_output', { workerId: worker.id });
    expect(bytes(small.items)).toBeLessThanOrEqual(16 * KB);
    expect(small.truncated).toBe(true);
    const big = await callM('read_worker_output', { workerId: worker.id, maxBytes: 65536 });
    expect(bytes(big.items)).toBeGreaterThan(48 * KB);
    expect(bytes(big.items)).toBeLessThanOrEqual(64 * KB);

    const pane = await callM('read_pane', { paneId: worker.id });
    expect(bytes(pane.items)).toBeLessThanOrEqual(16 * KB);
    // The coordinator reads the latest part: the newest item is there, within 16 KB.
    const tail = await call('read_pane', { paneId: worker.id });
    expect(bytes(tail.items)).toBeLessThanOrEqual(16 * KB);
    expect(tail.items.at(-1).text.startsWith('9')).toBe(true);
    const tailBig = await call('read_pane', { paneId: worker.id, maxBytes: 65536 });
    expect(tailBig.items.length).toBeGreaterThan(tail.items.length);
  });

  it('a note is capped too and says so', async () => {
    const { store, projectId, callM } = team();
    const note = store.panes.create({ projectId, kind: 'note', title: 'n', rect: { x: 0, y: 0, w: 300, h: 200 }, config: {} });
    store.notes.save(note.id, long(20 * KB), 1);
    const r = await callM('read_pane', { paneId: note.id });
    expect(Buffer.byteLength(r.text)).toBe(16 * KB);
    expect(r.truncated).toBe(true);
  });

  it('maxBytes outside 1 KB..64 KB is refused by the schema', async () => {
    const { worker, callM, call } = team();
    expect(await code(callM('read_worker_output', { workerId: worker.id, maxBytes: 65537 }))).toBe('BAD_REQUEST');
    expect(await code(callM('read_pane', { paneId: worker.id, maxBytes: 100 }))).toBe('BAD_REQUEST');
    expect(await code(call('read_pane', { paneId: worker.id, maxBytes: 1_000_000 }))).toBe('BAD_REQUEST');
  });
});
