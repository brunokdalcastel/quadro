import { recordClosedSession } from '../agents/sessionHistory.js';
import type { Charters } from '../orchestration/charters.js';
import type { Store } from '../store/index.js';
import type { Pane } from '../../shared/types.js';
import type { DeletePaneResult } from './deletePane.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

export interface ClearConversationDeps {
  store: Store;
  router: { broadcast(topic: 'pane.updated', payload: Pane): void };
  agents: { stop(paneId: string): Promise<void> };
  /** Closes one worker pane (deletePane with the default worktree policy). */
  closePane(paneId: string): Promise<DeletePaneResult | undefined>;
  /** Team charters: a cleared lead must get its charter again in the new session. */
  charters?: Pick<Charters, 'resetDelivery'>;
}

export interface ClearConversationResult {
  pane: AgentPane;
  /** Workers of a team lead that were closed. */
  closedWorkers: number;
  /** Isolated workers whose worktree had changes (kept on disk) or could not be removed. */
  keptWorktrees: { path: string; branch: string }[];
}

export class ClearConversationError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'BAD_REQUEST',
    message: string,
  ) {
    super(message);
  }
}

/**
 * "Limpar conversa": stops the agent, files its session (resumable from "Novo agente", transcript kept in the
 * archive so search still finds it) and leaves the pane empty, so the next message starts a new session.
 * On a team lead it also closes the lead's workers first and resets the charter delivery, so the first message
 * of the new session carries the team charter again.
 */
export async function clearConversation(deps: ClearConversationDeps, paneId: string, now = Date.now()): Promise<ClearConversationResult> {
  const { store } = deps;
  const pane = needAgent(store, paneId);
  if (pane.config.role === 'coordinator') throw new ClearConversationError('BAD_REQUEST', 'use coordinator.newConversation for the coordinator');

  let closedWorkers = 0;
  const keptWorktrees: { path: string; branch: string }[] = [];
  if (pane.config.role === 'master') {
    for (const w of workersOf(store, pane)) {
      const r = await deps.closePane(w.id);
      if (!r) continue;
      closedWorkers++;
      const wt = r.worktree;
      if (wt && ('kept' in wt || 'error' in wt)) keptWorktrees.push({ path: wt.path, branch: wt.branch });
    }
  }

  await deps.agents.stop(paneId);
  const fresh = needAgent(store, paneId); // the stop may have saved a session id
  const sessionId = fresh.config.sessionId;
  if (sessionId === undefined) {
    store.transcript.clear(paneId);
  } else {
    recordClosedSession(store.settings, fresh.projectId, {
      sessionId,
      agent: fresh.config.agent,
      ...(fresh.config.model !== undefined && { model: fresh.config.model }),
      title: fresh.title,
      closedAt: now,
    });
    store.transcript.archive(paneId, sessionId);
  }
  // After the stop, so a late idle event cannot deliver a pending update to the old session.
  if (pane.config.role === 'master') deps.charters?.resetDelivery(paneId);
  const { sessionId: _old, ...config } = fresh.config;
  const updated = store.panes.update(paneId, { config });
  if (!updated || updated.kind !== 'agent') throw new ClearConversationError('NOT_FOUND', 'pane not found');
  deps.router.broadcast('pane.updated', updated);
  return { pane: updated, closedWorkers, keptWorktrees };
}

function needAgent(store: Store, paneId: string): AgentPane {
  const p = store.panes.get(paneId);
  if (!p) throw new ClearConversationError('NOT_FOUND', 'pane not found');
  if (p.kind !== 'agent') throw new ClearConversationError('BAD_REQUEST', 'only agent panes have a conversation');
  return p;
}

function workersOf(store: Store, lead: AgentPane): AgentPane[] {
  return store.panes
    .listByProject(lead.projectId)
    .filter((p): p is AgentPane => p.kind === 'agent' && p.ownerPaneId === lead.id && p.config.role === 'worker');
}
