import { z } from 'zod';
import type { WorkerGuard } from '../../shared/protocol.js';
import type { EffectiveRules } from '../../shared/rules.js';
import type { Pane } from '../../shared/types.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';

/**
 * Correction cap per worker (0.8 M1). Each `send_to_worker` the daemon accepts counts as one round; at the cap the
 * next one is refused, the user is told once, and only the user lifts it. The first instruction (spawn) is not a round.
 */

export const RetryStateSchema = z.object({ count: z.number().int().min(0), capped: z.boolean() });
export type RetryState = z.infer<typeof RetryStateSchema>;

export const retryKey = (paneId: string): string => `worker.retries.${paneId}`;

export type SendDecision = { ok: true; next: RetryState } | { ok: false; next: RetryState };

/** Pure. Refuses when `count >= cap` (and marks `capped`); otherwise counts the round. */
export function decideSend(state: RetryState, cap: number): SendDecision {
  if (state.count >= cap) return { ok: false, next: { count: state.count, capped: true } };
  return { ok: true, next: { count: state.count + 1, capped: false } };
}

export class RetryCapError extends Error {
  constructor(message: string) {
    super(message);
  }
}

type AgentPane = Extract<Pane, { kind: 'agent' }>;

export interface RetryCapDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log: Pick<Logger, 'warn' | 'info'>;
  /** The rules in force for the team of this worker. */
  rulesFor: (paneId: string) => EffectiveRules;
  now?: () => number;
}

export class RetryCap {
  constructor(private readonly d: RetryCapDeps) {}

  private read(paneId: string): RetryState {
    const r = RetryStateSchema.safeParse(this.d.store.settings.get<unknown>(retryKey(paneId)));
    return r.success ? r.data : { count: 0, capped: false };
  }

  private write(paneId: string, s: RetryState): void {
    this.d.store.settings.set(retryKey(paneId), s);
  }

  /** A new worker starts at zero. */
  reset(paneId: string): void {
    this.write(paneId, { count: 0, capped: false });
  }

  /**
   * Checks one more round. Throws `RetryCapError` at the cap (telling the user on the first refusal). Returns a
   * `commit` to call once the message was delivered or held: only then does the round count.
   */
  beforeSend(worker: AgentPane): () => void {
    const cap = this.d.rulesFor(worker.id).retryCap;
    const state = this.read(worker.id);
    const decision = decideSend(state, cap);
    if (!decision.ok) {
      if (!state.capped) {
        this.write(worker.id, decision.next);
        this.announceCap(worker, state.count, cap);
      }
      throw new RetryCapError(
        `worker ${worker.number} already received ${state.count} corrections (cap ${cap}); the user was told and decides whether to allow more. Do not close or recreate the worker to get around this: report what is left with notify_user and end your turn.`,
      );
    }
    return () => this.write(worker.id, { count: this.read(worker.id).count + 1, capped: false });
  }

  /** `close_worker` is refused only once the worker hit the cap (a worker with exactly N rounds may be closed). */
  assertClosable(worker: AgentPane): void {
    if (this.read(worker.id).capped) {
      throw new RetryCapError(`worker ${worker.number} reached its correction cap; the user decides what happens next. Do not close it: report with notify_user and end your turn.`);
    }
  }

  /** The user allowed more rounds: zero the count and lift the block. */
  release(paneId: string): WorkerGuard {
    const w = this.d.store.panes.get(paneId);
    if (!w || w.kind !== 'agent') throw new RetryCapError('worker not found');
    const cap = this.d.rulesFor(paneId).retryCap;
    this.write(paneId, { count: 0, capped: false });
    tryRecordEvent(this.d.store, this.d.log, w, 'retry.released', { cap }, this.d.now?.());
    this.d.log.info('worker corrections released', { paneId });
    this.broadcast(w);
    return this.state(paneId);
  }

  state(paneId: string): WorkerGuard {
    const s = this.read(paneId);
    return { retry: { count: s.count, cap: this.d.rulesFor(paneId).retryCap, capped: s.capped }, releasedRules: this.releasedOf(paneId) };
  }

  private releasedOf(paneId: string): string[] {
    const p = this.d.store.panes.get(paneId);
    return p && p.kind === 'agent' ? [...(p.config.releasedRules ?? [])] : [];
  }

  /** A pane was closed: its counter goes too. */
  forget(paneId: string): void {
    this.d.store.settings.delete(retryKey(paneId));
  }

  private announceCap(worker: AgentPane, count: number, cap: number): void {
    this.d.router.broadcast('notify', {
      projectId: worker.projectId,
      paneId: worker.id,
      message: `Worker ${worker.number} chegou ao teto de ${cap} correções. Liberar mais ${cap}?`,
      action: { label: `Liberar mais ${cap}`, method: 'worker.releaseRetry', paneId: worker.id },
    });
    tryRecordEvent(this.d.store, this.d.log, worker, 'retry.capped', { count, cap }, this.d.now?.());
    this.broadcast(worker);
  }

  private broadcast(worker: AgentPane): void {
    this.d.router.broadcast('worker.guard', { projectId: worker.projectId, paneId: worker.id });
  }
}
