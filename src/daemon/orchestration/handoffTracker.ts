import type { AgentEvent } from '../../shared/types.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { parseHandoff, type Handoff, type HandoffStatus } from './handoff.js';

/** Last handoff of a worker, kept until its next turn ends (0.10, G3). */
export interface WorkerHandoff {
  status: HandoffStatus | null;
  /** True when the turn completed without a handoff block. */
  missing: boolean;
  handoff?: Handoff;
}

export const handoffKey = (paneId: string): string => `worker.handoff.${paneId}`;

/** Reads each worker's final message when its turn completes: timeline event `handoff`, header chip, wait results. */
export class HandoffTracker {
  constructor(private readonly d: { store: Pick<Store, 'panes' | 'events' | 'settings'>; router: Pick<RpcRouter, 'broadcast'>; log?: Pick<Logger, 'warn'> }) {}

  onAgentEvent(paneId: string, e: AgentEvent): void {
    if (e.type !== 'turn.end' || e.reason !== 'completed') return;
    const pane = this.d.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent' || pane.config.role !== 'worker') return;
    const h = parseHandoff(e.lastText);
    const state: WorkerHandoff = h ? { status: h.status, missing: false, handoff: h } : { status: null, missing: true };
    this.d.store.settings.set(handoffKey(paneId), state);
    tryRecordEvent(this.d.store, this.d.log, pane, 'handoff', h ? { status: h.status, decisions: h.decisions.length, questions: h.questions.length } : { missing: true });
    this.d.router.broadcast('worker.handoff', { projectId: pane.projectId, paneId, status: state.status, missing: state.missing });
  }

  get(paneId: string): WorkerHandoff | undefined {
    return this.d.store.settings.get<WorkerHandoff>(handoffKey(paneId)) ?? undefined;
  }

  forget(paneId: string): void {
    this.d.store.settings.delete(handoffKey(paneId));
  }
}
