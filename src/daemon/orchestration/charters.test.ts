import { describe, expect, it } from 'vitest';
import { charterHash, TeamCharterSchema } from '../../shared/teamCharter.js';
import type { AgentEvent, Pane } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import { nullLogger } from '../log.js';
import { RpcRouter } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createStore, type Store } from '../store/index.js';
import { charterKey, charterSentKey, Charters, CharterError, readCharter } from './charters.js';

class FakeAgents {
  readonly status = new Map<string, string>();
  readonly sent: { paneId: string; text: string }[] = [];
  isRunning(id: string) {
    return this.status.has(id);
  }
  state(id: string) {
    return { status: this.status.get(id) ?? 'exited', lastText: '', pendingApprovals: [] };
  }
  async send(id: string, text: string) {
    this.sent.push({ paneId: id, text });
  }
}

function addPane(store: Store, projectId: string, role: 'master' | 'worker' | 'solo', owner?: string): Pane {
  return store.panes.create({
    projectId,
    kind: 'agent',
    title: role,
    rect: { x: 0, y: 0, w: 640, h: 520 },
    ...(owner && { ownerPaneId: owner }),
    config: { agent: 'claude', role, permissionMode: 'auto' },
  });
}

function setup() {
  const store = createStore(openDb(':memory:'));
  const router = new RpcRouter(nullLogger);
  const topics: { topic: string }[] = [];
  router.addConnection({ send: (t) => topics.push(JSON.parse(t) as { topic: string }) });
  const agents = new FakeAgents();
  const charters = new Charters({ store, router, agents: agents as unknown as AgentManager, log: nullLogger });
  const projectId = store.projects.open('C:\\proj').id;
  const lead = addPane(store, projectId, 'master');
  const worker = addPane(store, projectId, 'worker', lead.id);
  return { store, topics, agents, charters, projectId, lead, worker };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const charter = TeamCharterSchema.parse({ version: 1, goal: 'Meta A' });

describe('Charters', () => {
  it('a worker sets the charter of its lead; solo panes have none', async () => {
    const { store, charters, projectId, lead, worker, topics } = setup();
    await charters.set(worker.id, { version: 1, goal: 'Meta A' });
    expect(readCharter(store, lead.id)?.goal).toBe('Meta A');
    expect(charters.get(worker.id)?.goal).toBe('Meta A');
    expect(topics.some((t) => t.topic === 'team.charter')).toBe(true);
    expect(store.events.list(projectId, { kinds: ['charter.updated'] })).toHaveLength(1);
    const solo = addPane(store, projectId, 'solo');
    await expect(charters.set(solo.id, charter)).rejects.toBeInstanceOf(CharterError);
  });

  it('puts the charter in front of the lead message once per version', async () => {
    const { charters, lead, worker } = setup();
    expect(charters.decorate(lead.id, 'oi')).toBe('oi');
    await charters.set(lead.id, charter); // lead not running: nothing is sent now
    const first = charters.decorate(lead.id, 'tarefa 1');
    expect(first).toContain('## Team charter');
    expect(first.endsWith('tarefa 1')).toBe(true);
    expect(charters.decorate(lead.id, 'tarefa 2')).toBe('tarefa 2');
    expect(charters.decorate(worker.id, 'x')).toBe('x');
    await charters.set(lead.id, { ...charter, goal: 'Meta B' });
    expect(charters.decorate(lead.id, 'tarefa 3')).toContain('Goal: Meta B');
  });

  it('a new CLI on the lead gets the charter again', async () => {
    const { store, charters, lead } = setup();
    await charters.set(lead.id, charter);
    charters.decorate(lead.id, 'a');
    store.panes.update(lead.id, { config: { agent: 'codex', role: 'master', permissionMode: 'auto' } });
    expect(charters.decorate(lead.id, 'b')).toContain('## Team charter');
  });

  it('resetDelivery makes the next lead message carry the charter again and keeps the charter', async () => {
    const { store, charters, lead } = setup();
    await charters.set(lead.id, charter);
    expect(charters.decorate(lead.id, 'a')).toContain('## Team charter');
    expect(charters.decorate(lead.id, 'b')).toBe('b');
    charters.resetDelivery(lead.id);
    expect(store.settings.get(charterSentKey(lead.id))).toBeUndefined();
    expect(store.settings.get(charterKey(lead.id))).toBeDefined();
    const next = charters.decorate(lead.id, 'c');
    expect(next.startsWith('## Team charter')).toBe(true);
    expect(next.endsWith('c')).toBe(true);
  });

  it('resetDelivery drops a pending update so a late idle does not send it', async () => {
    const { charters, agents, lead } = setup();
    agents.status.set(lead.id, 'working');
    await charters.set(lead.id, charter); // busy: the update waits for the next idle
    charters.resetDelivery(lead.id);
    charters.onAgentEvent(lead.id, { type: 'status', status: 'idle' } as AgentEvent);
    await tick();
    expect(agents.sent).toHaveLength(0);
  });

  it('sends the update now when idle, at the next idle when busy', async () => {
    const { store, charters, agents, lead } = setup();
    agents.status.set(lead.id, 'idle');
    await charters.set(lead.id, charter);
    expect(agents.sent).toHaveLength(1);
    expect(agents.sent[0]?.text).toContain('[Quadro] The user updated the team charter');
    expect(store.settings.get<string>(charterSentKey(lead.id))).toBe(`${charterHash(charter)}|claude`);

    agents.status.set(lead.id, 'working');
    await charters.set(lead.id, { ...charter, goal: 'Meta C' });
    expect(agents.sent).toHaveLength(1);
    const idle: AgentEvent = { type: 'status', status: 'idle' };
    agents.status.set(lead.id, 'idle');
    charters.onAgentEvent(lead.id, idle);
    await tick();
    expect(agents.sent).toHaveLength(2);
    expect(agents.sent[1]?.text).toContain('Meta C');
  });

  it('removes the charter with null and forgets it with the pane', async () => {
    const { store, charters, lead } = setup();
    await charters.set(lead.id, charter);
    await charters.set(lead.id, null);
    expect(charters.get(lead.id)).toBeUndefined();
    await charters.set(lead.id, charter);
    charters.forget(lead.id);
    expect(store.settings.get(charterKey(lead.id))).toBeUndefined();
  });

  it('ignores an invalid stored charter', () => {
    const { store, charters, lead } = setup();
    store.settings.set(charterKey(lead.id), { version: 9 });
    expect(charters.get(lead.id)).toBeUndefined();
    expect(charters.decorate(lead.id, 'oi')).toBe('oi');
  });
});
