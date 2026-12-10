import type { AgentEvent, AgentStatus, Pane } from '../../shared/types.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';

const MIN = 60_000;
const FIRED_CAP = 50;

export interface AbsenceCfg {
  workerSilentMin: number;
  approvalWaitMin: number;
}

/** What the watch remembers about one agent pane. */
export interface AbsenceState {
  isWorker: boolean;
  lastEventAt: number;
  status: AgentStatus | undefined;
  /** Pending approvals and when they were asked. */
  approvalsSince: Map<string, number>;
  /** Keys of the alarms already raised: one warning per occurrence. */
  fired: Set<string>;
}

export interface Alarm {
  kind: 'silent' | 'approval';
  /** `silent:<lastEventAt>` or `approval:<approvalId>`. */
  key: string;
  minutes: number;
}

export function newAbsenceState(isWorker: boolean, now: number): AbsenceState {
  return { isWorker, lastEventAt: now, status: undefined, approvalsSince: new Map(), fired: new Set() };
}

/** Alarms due for one pane at `now`. Pure: the caller adds the returned keys to `fired`. */
export function dueAlarms(state: AbsenceState, now: number, cfg: AbsenceCfg): Alarm[] {
  const out: Alarm[] = [];
  if (state.isWorker && state.status === 'working' && now - state.lastEventAt >= cfg.workerSilentMin * MIN) {
    const key = `silent:${state.lastEventAt}`;
    if (!state.fired.has(key)) out.push({ kind: 'silent', key, minutes: Math.floor((now - state.lastEventAt) / MIN) });
  }
  for (const [id, since] of state.approvalsSince) {
    if (now - since < cfg.approvalWaitMin * MIN) continue;
    const key = `approval:${id}`;
    if (!state.fired.has(key)) out.push({ kind: 'approval', key, minutes: Math.floor((now - since) / MIN) });
  }
  return out;
}

/** The warning shown to the user, in Portuguese. */
export function alarmMessage(pane: Pick<Pane, 'number'>, role: 'worker' | 'other', a: Alarm): string {
  if (a.kind === 'silent') return `Worker ${pane.number} está há ${a.minutes} min sem saída.`;
  return `${role === 'worker' ? 'Worker ' : '#'}${pane.number} espera sua aprovação há ${a.minutes} min.`;
}

export interface AbsenceWatchDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log: Logger;
  /** Minutes of the pane's effective rules. */
  cfgFor: (paneId: string) => AbsenceCfg;
  now?: () => number;
  intervalMs?: number;
}

/**
 * Absence alarm (M5): warns when a worker has been silent while working, or when an approval waits for the user too
 * long. Each occurrence warns once; a new event rearms the silence alarm. Terminals are not watched.
 */
export class AbsenceWatch {
  private readonly panes = new Map<string, AbsenceState>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly d: AbsenceWatchDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), this.d.intervalMs ?? 30_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  forget(paneId: string): void {
    this.panes.delete(paneId);
  }

  /** Feed with every agent event. */
  ingest(paneId: string, e: AgentEvent): void {
    const now = (this.d.now ?? Date.now)();
    let s = this.panes.get(paneId);
    if (!s) {
      const pane = this.d.store.panes.get(paneId);
      if (!pane || pane.kind !== 'agent') return;
      s = newAbsenceState(pane.config.role === 'worker', now);
      this.panes.set(paneId, s);
    }
    s.lastEventAt = now;
    switch (e.type) {
      case 'status':
        s.status = e.status;
        if (e.status === 'exited' || e.status === 'idle') s.approvalsSince.clear();
        break;
      case 'approval.request':
        s.approvalsSince.set(e.approvalId, now);
        break;
      case 'approval.resolved':
        s.approvalsSince.delete(e.approvalId);
        break;
      case 'turn.end':
        s.approvalsSince.clear();
        break;
      default:
        break;
    }
  }

  /** One pass over the watched panes; exposed for tests. */
  check(): void {
    const now = (this.d.now ?? Date.now)();
    for (const [paneId, s] of this.panes) {
      try {
        const pane = this.d.store.panes.get(paneId);
        if (!pane || pane.kind !== 'agent') {
          this.panes.delete(paneId);
          continue;
        }
        const alarms = dueAlarms(s, now, this.d.cfgFor(paneId));
        for (const a of alarms) {
          if (s.fired.size >= FIRED_CAP) s.fired.clear();
          s.fired.add(a.key);
          this.d.router.broadcast('notify', {
            projectId: pane.projectId,
            paneId,
            message: alarmMessage(pane, s.isWorker ? 'worker' : 'other', a),
          });
          tryRecordEvent(this.d.store, this.d.log, pane, 'alarm', { alarm: a.kind, minutes: a.minutes }, now);
        }
      } catch (err) {
        this.d.log.warn('absence check failed', { paneId, err: err instanceof Error ? err.message : String(err) });
      }
    }
  }
}
