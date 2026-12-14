import { describe, expect, it, vi } from 'vitest';
import type { AgentManager } from '../agents/agentManager.js';
import { listClosedSessions } from '../agents/sessionHistory.js';
import { nullLogger } from '../log.js';
import { Charters } from '../orchestration/charters.js';
import { openDb } from '../store/db.js';
import { createStore, type Store } from '../store/index.js';
import type { AgentRole } from '../../shared/types.js';
import { clearConversation, ClearConversationError, type ClearConversationDeps } from './clearConversation.js';
import type { DeletePaneResult } from './deletePane.js';

const rect = { x: 0, y: 0, w: 100, h: 100 };

function setup(closeResult?: (id: string) => DeletePaneResult) {
  const store = createStore(openDb(':memory:'));
  const projectId = store.projects.open('C:\\proj').id;
  const broadcast = vi.fn();
  const stop = vi.fn(async () => {});
  const resetDelivery = vi.fn();
  const closed: string[] = [];
  const deps: ClearConversationDeps = {
    store,
    router: { broadcast },
    agents: { stop },
    charters: { resetDelivery },
    closePane: async (id) => {
      closed.push(id);
      store.panes.delete(id);
      return closeResult?.(id) ?? { deleted: true };
    },
  };
  return { store, projectId, deps, broadcast, stop, resetDelivery, closed };
}

function agent(store: Store, projectId: string, role: AgentRole, opts: { owner?: string; title?: string } = {}) {
  return store.panes.create({
    projectId,
    kind: 'agent',
    rect,
    ...(opts.title && { title: opts.title }),
    ...(opts.owner && { ownerPaneId: opts.owner }),
    config: { agent: 'claude', role, permissionMode: 'auto' },
  });
}

function talk(store: Store, paneId: string, sessionId: string, text: string): void {
  const p = store.panes.get(paneId);
  if (!p || p.kind !== 'agent') throw new Error('no pane');
  store.panes.update(paneId, { config: { ...p.config, sessionId } });
  store.transcript.append(paneId, [
    { kind: 'user', text },
    { kind: 'assistant', text: `ok ${text}` },
  ]);
}

describe('clearConversation', () => {
  it('files the session, archives the transcript and leaves the pane empty', async () => {
    const { store, projectId, deps, broadcast, stop } = setup();
    const p = agent(store, projectId, 'solo', { title: 'OS 123' });
    talk(store, p.id, 'sess-1', 'trocar fonte');

    const r = await clearConversation(deps, p.id, 1000);

    expect(stop).toHaveBeenCalledWith(p.id);
    expect(r.pane.config.sessionId).toBeUndefined();
    expect(store.transcript.list(p.id, 0, 10)).toHaveLength(0);
    expect(listClosedSessions(store.settings, projectId)).toEqual([{ sessionId: 'sess-1', agent: 'claude', title: 'OS 123', closedAt: 1000 }]);
    // Archived, so a later restore brings it back.
    store.transcript.restore(p.id, 'sess-1');
    expect(store.transcript.list(p.id, 0, 10).map((i) => i.text)).toEqual(['trocar fonte', 'ok trocar fonte']);
    expect(broadcast).toHaveBeenCalledWith('pane.updated', expect.objectContaining({ id: p.id }));
  });

  it('just empties a pane that never got a session', async () => {
    const { store, projectId, deps } = setup();
    const p = agent(store, projectId, 'solo');
    store.transcript.append(p.id, [{ kind: 'error', text: 'falhou ao iniciar' }]);
    await clearConversation(deps, p.id);
    expect(store.transcript.list(p.id, 0, 10)).toHaveLength(0);
    expect(listClosedSessions(store.settings, projectId)).toEqual([]);
  });

  it('closes the workers of a team lead and keeps everything else', async () => {
    const { store, projectId, deps, closed } = setup();
    const lead = agent(store, projectId, 'master');
    const w1 = agent(store, projectId, 'worker', { owner: lead.id });
    const w2 = agent(store, projectId, 'worker', { owner: lead.id });
    const otherLead = agent(store, projectId, 'master');
    const otherWorker = agent(store, projectId, 'worker', { owner: otherLead.id });
    const solo = agent(store, projectId, 'solo', { owner: lead.id });

    const r = await clearConversation(deps, lead.id);

    expect(closed.sort()).toEqual([w1.id, w2.id].sort());
    expect(r.closedWorkers).toBe(2);
    expect(store.panes.get(lead.id)).toBeDefined();
    expect(store.panes.get(otherWorker.id)).toBeDefined();
    expect(store.panes.get(solo.id)).toBeDefined();
  });

  it('reports worktrees left on disk', async () => {
    const { store, projectId, deps } = setup(() => ({ deleted: true, worktree: { kept: true, path: 'C:\\wt', branch: 'quadro/w', reason: 'dirty' } }));
    const lead = agent(store, projectId, 'master');
    agent(store, projectId, 'worker', { owner: lead.id });
    const r = await clearConversation(deps, lead.id);
    expect(r.keptWorktrees).toEqual([{ path: 'C:\\wt', branch: 'quadro/w' }]);
  });

  it('leaves the workers alone when a worker is cleared', async () => {
    const { store, projectId, deps, closed } = setup();
    const lead = agent(store, projectId, 'master');
    const w = agent(store, projectId, 'worker', { owner: lead.id });
    talk(store, w.id, 'sess-w', 'x');
    await clearConversation(deps, w.id);
    expect(closed).toEqual([]);
    expect(store.panes.get(lead.id)).toBeDefined();
  });

  it('resets the charter delivery of a cleared lead, after stopping it', async () => {
    const { store, projectId, deps, stop, resetDelivery } = setup();
    const lead = agent(store, projectId, 'master');
    await clearConversation(deps, lead.id);
    expect(resetDelivery).toHaveBeenCalledWith(lead.id);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(resetDelivery.mock.invocationCallOrder[0] ?? 0);
  });

  it('does not touch the charter delivery when a non-lead agent is cleared', async () => {
    const { store, projectId, deps, resetDelivery } = setup();
    const lead = agent(store, projectId, 'master');
    const w = agent(store, projectId, 'worker', { owner: lead.id });
    const solo = agent(store, projectId, 'solo');
    await clearConversation(deps, w.id);
    await clearConversation(deps, solo.id);
    expect(resetDelivery).not.toHaveBeenCalled();
  });

  it('the first message after clearing a lead carries the team charter again', async () => {
    const { store, projectId, deps, broadcast } = setup();
    const agents = { isRunning: () => false, state: () => ({ status: 'exited' }), send: async () => {} };
    const charters = new Charters({ store, router: { broadcast }, agents: agents as unknown as AgentManager, log: nullLogger });
    const lead = agent(store, projectId, 'master');
    await charters.set(lead.id, { version: 1, goal: 'Meta A' });
    expect(charters.decorate(lead.id, 'a')).toContain('## Team charter');
    expect(charters.decorate(lead.id, 'b')).toBe('b');

    await clearConversation({ ...deps, charters }, lead.id);

    const next = charters.decorate(lead.id, 'c');
    expect(next.startsWith('## Team charter')).toBe(true);
    expect(next.endsWith('c')).toBe(true);
  });

  it('refuses the coordinator, non-agent panes and unknown ids', async () => {
    const { store, projectId, deps } = setup();
    const coord = store.panes.create(
      { projectId, kind: 'agent', rect, config: { agent: 'claude', role: 'coordinator', permissionMode: 'auto' } },
      Date.now(),
      { hidden: true },
    );
    const note = store.panes.create({ projectId, kind: 'note', rect, config: {} });
    await expect(clearConversation(deps, coord.id)).rejects.toBeInstanceOf(ClearConversationError);
    await expect(clearConversation(deps, note.id)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(clearConversation(deps, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
