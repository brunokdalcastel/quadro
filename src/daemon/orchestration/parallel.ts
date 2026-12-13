import { DEFAULT_MAX_PARALLEL, type IsolatePolicy } from '../../shared/teamCharter.js';

/** A worker of the team as the parallel rules see it. */
export interface TeamWorker {
  id: string;
  number: number;
  title: string;
  /** Agent status (`starting`, `working`, `awaiting_approval` count as busy). */
  status: string;
  implementer: boolean;
}

const BUSY = new Set(['starting', 'working', 'awaiting_approval']);

export const busyWorkers = (workers: TeamWorker[]): TeamWorker[] => workers.filter((w) => BUSY.has(w.status));

/**
 * Pure rule (0.10, G6). At the cap (`maxParallel`, default 3 with or without a charter) a new worker turn is refused
 * with the list of busy workers. `exceptId` is the worker receiving the message (it is not busy, or BUSY wins first).
 */
export function parallelRefusal(workers: TeamWorker[], maxParallel = DEFAULT_MAX_PARALLEL, exceptId?: string): string | undefined {
  const busy = busyWorkers(workers).filter((w) => w.id !== exceptId);
  if (busy.length < maxParallel) return undefined;
  const list = busy.map((w) => `#${w.number} ${w.title} (${w.status})`).join(', ');
  return `${busy.length} workers are busy, the team limit is ${maxParallel}: ${list}. Use wait_for_any and try again when one finishes.`;
}

export type IsolateDecision = { isolate: false } | { isolate: true; reason?: string };

/**
 * Pure rule (0.10, G6). `never` (or no charter) keeps what the lead asked. `always` isolates every implementer.
 * `auto` isolates an implementer opened while another implementer of the team is busy.
 */
export function isolateDecision(policy: IsolatePolicy | undefined, requested: boolean, implementer: boolean, workers: TeamWorker[]): IsolateDecision {
  if (requested) return { isolate: true };
  if (policy === undefined || policy === 'never' || !implementer) return { isolate: false };
  if (policy === 'always') return { isolate: true, reason: 'the team charter isolates every implementer' };
  const other = busyWorkers(workers).find((w) => w.implementer);
  return other ? { isolate: true, reason: `implementer #${other.number} is already working at the same time` } : { isolate: false };
}
