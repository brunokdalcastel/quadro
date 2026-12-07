import type { AgentManager } from '../agents/agentManager.js';
import { recordClosedSession } from '../agents/sessionHistory.js';
import { removeWorktree } from '../git/worktrees.js';
import type { PtyManager } from '../pty/ptyManager.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { paneEventData, tryRecordEvent } from '../store/projectEvents.js';
import type { Worktree } from '../../shared/types.js';

export interface PaneOps {
  store: Store;
  router: RpcRouter;
  pty: PtyManager;
  agents: AgentManager;
  /** Called after the pane is gone (releases anyone waiting on it). */
  onClosed?: (paneId: string) => void;
}

/**
 * What happens to an isolated worker's worktree. `keep-if-dirty` (default, and what close_worker uses) removes a
 * clean worktree and keeps a dirty one; `force` removes it anyway; `keep` leaves folder and branch alone.
 */
export type WorktreePolicy = 'keep-if-dirty' | 'force' | 'keep';

export type WorktreeOutcome =
  | { removed: true; branchKept: boolean }
  | { kept: true; path: string; branch: string; reason: 'dirty' | 'asked' }
  | { error: string; path: string; branch: string };

export interface DeletePaneResult {
  deleted: true;
  worktree?: WorktreeOutcome;
}

/** Stops whatever runs in the pane, removes it and tells the clients. Returns undefined if it did not exist. */
export async function deletePane(ops: PaneOps, id: string, opts: { worktreePolicy?: WorktreePolicy } = {}): Promise<DeletePaneResult | undefined> {
  const { store, router, pty, agents } = ops;
  const pane = store.panes.get(id);
  if (!pane) return undefined;
  await pty.close(id);
  await agents.stop(id);
  // After the agent stopped, so no process holds files in the folder.
  const worktree = pane.kind === 'agent' && pane.config.worktree ? await closeWorktree(pane.config.worktree, opts.worktreePolicy ?? 'keep-if-dirty') : undefined;
  if (pane.kind === 'agent' && pane.config.sessionId) {
    recordClosedSession(store.settings, pane.projectId, {
      sessionId: pane.config.sessionId,
      agent: pane.config.agent,
      ...(pane.config.model !== undefined && { model: pane.config.model }),
      title: pane.title,
      closedAt: Date.now(),
    });
  }
  // Before the delete and the demotion: the event keeps the pane's team.
  tryRecordEvent(store, undefined, pane, 'pane.closed', paneEventData(pane));
  if (pane.kind === 'agent' && pane.config.role === 'master') demoteWorkers(ops, id, pane.projectId, pane.title);
  store.panes.delete(id);
  router.broadcast('pane.deleted', { id, projectId: pane.projectId });
  ops.onClosed?.(id);
  return { deleted: true, ...(worktree && { worktree }) };
}

async function closeWorktree(wt: Worktree, policy: WorktreePolicy): Promise<WorktreeOutcome> {
  const where = { path: wt.path, branch: wt.branch };
  if (policy === 'keep') return { kept: true, ...where, reason: 'asked' };
  try {
    const r = await removeWorktree(wt, { force: policy === 'force' });
    return 'kept' in r ? { kept: true, ...where, reason: 'dirty' } : r;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), ...where };
  }
}

/** Workers outlive their master: they become standalone agents and the user is told. */
function demoteWorkers(ops: PaneOps, masterId: string, projectId: string, masterTitle: string): void {
  let count = 0;
  for (const p of ops.store.panes.listByProject(projectId)) {
    if (p.kind !== 'agent' || p.ownerPaneId !== masterId || p.config.role !== 'worker') continue;
    const updated = ops.store.panes.update(p.id, { config: { ...p.config, role: 'solo' } });
    if (updated) ops.router.broadcast('pane.updated', updated);
    count++;
  }
  if (count > 0) {
    ops.router.broadcast('notify', {
      projectId,
      message: `${masterTitle} was closed; its ${count} worker${count === 1 ? '' : 's'} keep running as standalone agents.`,
    });
  }
}
