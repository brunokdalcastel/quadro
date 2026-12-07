import type { SettingsRepo } from '../store/repos/settingsRepo.js';
import { MessageFromSchema, type MessageFrom } from '../../shared/types.js';

/**
 * Per-pane message queues persisted in settings `<scope>.<projectId>`, so they survive a daemon restart.
 * - `coordinator.leadQueue`: messages the project coordinator sent to busy team leads (§C3), delivered (joined)
 *   when the lead is idle.
 * - `team.heldQueue`: messages for agents of a team paused by its quota limit (B3), delivered on release.
 */
export type QueueScope = 'coordinator.leadQueue' | 'team.heldQueue';
export type LeadQueue = Record<string, string[]>;

/** Messages kept per pane; older ones are dropped first. */
export const LEAD_QUEUE_MAX = 50;

type Settings = Pick<SettingsRepo, 'get' | 'set' | 'delete'>;
const key = (scope: QueueScope, projectId: string): string => `${scope}.${projectId}`;

export function readQueue<T>(settings: Settings, scope: QueueScope, projectId: string, valid: (v: unknown) => v is T): Record<string, T[]> {
  const raw = settings.get<unknown>(key(scope, projectId));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, T[]> = {};
  for (const [paneId, msgs] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(msgs)) continue;
    const ok = msgs.filter(valid);
    if (ok.length > 0) out[paneId] = ok;
  }
  return out;
}

function write<T>(settings: Settings, scope: QueueScope, projectId: string, q: Record<string, T[]>): void {
  if (Object.keys(q).length === 0) settings.delete(key(scope, projectId));
  else settings.set(key(scope, projectId), q);
}

/** Appends a message; returns its position in the pane's queue (1-based). */
export function pushQueue<T>(settings: Settings, scope: QueueScope, projectId: string, paneId: string, message: T, valid: (v: unknown) => v is T): number {
  const q = readQueue(settings, scope, projectId, valid);
  const list = [...(q[paneId] ?? []), message].slice(-LEAD_QUEUE_MAX);
  q[paneId] = list;
  write(settings, scope, projectId, q);
  return list.length;
}

/** Removes and returns every message waiting for a pane. */
export function takeQueue<T>(settings: Settings, scope: QueueScope, projectId: string, paneId: string, valid: (v: unknown) => v is T): T[] {
  const q = readQueue(settings, scope, projectId, valid);
  const list = q[paneId] ?? [];
  if (list.length === 0) return [];
  delete q[paneId];
  write(settings, scope, projectId, q);
  return list;
}

/** Puts messages back in front of the queue (delivery failed). */
export function requeue<T>(settings: Settings, scope: QueueScope, projectId: string, paneId: string, messages: T[], valid: (v: unknown) => v is T): void {
  if (messages.length === 0) return;
  const q = readQueue(settings, scope, projectId, valid);
  q[paneId] = [...messages, ...(q[paneId] ?? [])].slice(-LEAD_QUEUE_MAX);
  write(settings, scope, projectId, q);
}

export function dropQueue<T>(settings: Settings, scope: QueueScope, projectId: string, paneId: string, valid: (v: unknown) => v is T): void {
  const q = readQueue(settings, scope, projectId, valid);
  if (!(paneId in q)) return;
  delete q[paneId];
  write(settings, scope, projectId, q);
}

// ---- coordinator → lead (strings; key unchanged since §C3) ----------------------------

const isString = (v: unknown): v is string => typeof v === 'string';
const LEAD: QueueScope = 'coordinator.leadQueue';

export const readLeadQueue = (settings: Settings, projectId: string): LeadQueue => readQueue(settings, LEAD, projectId, isString);
export const queuedCount = (settings: Settings, projectId: string, paneId: string): number => readLeadQueue(settings, projectId)[paneId]?.length ?? 0;
export const pushLeadMessage = (settings: Settings, projectId: string, paneId: string, message: string): number => pushQueue(settings, LEAD, projectId, paneId, message, isString);
export const takeLeadMessages = (settings: Settings, projectId: string, paneId: string): string[] => takeQueue(settings, LEAD, projectId, paneId, isString);
export const requeueLeadMessages = (settings: Settings, projectId: string, paneId: string, messages: string[]): void => requeue(settings, LEAD, projectId, paneId, messages, isString);
export const dropLeadQueue = (settings: Settings, projectId: string, paneId: string): void => dropQueue(settings, LEAD, projectId, paneId, isString);

// ---- held by a team's quota limit (B3) ----------------------------------------------

export interface HeldMessage {
  text: string;
  /** The agent that sent it (lead → worker); absent for the user's own messages. */
  from?: MessageFrom;
  ts: number;
}
const HELD: QueueScope = 'team.heldQueue';
export const isHeldMessage = (v: unknown): v is HeldMessage => {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return typeof m['text'] === 'string' && typeof m['ts'] === 'number' && (m['from'] === undefined || MessageFromSchema.safeParse(m['from']).success);
};
export const readHeldQueue = (settings: Settings, projectId: string): Record<string, HeldMessage[]> => readQueue(settings, HELD, projectId, isHeldMessage);
export const pushHeldMessage = (settings: Settings, projectId: string, paneId: string, m: HeldMessage): number => pushQueue(settings, HELD, projectId, paneId, m, isHeldMessage);
export const takeHeldMessages = (settings: Settings, projectId: string, paneId: string): HeldMessage[] => takeQueue(settings, HELD, projectId, paneId, isHeldMessage);
export const requeueHeldMessages = (settings: Settings, projectId: string, paneId: string, ms: HeldMessage[]): void => requeue(settings, HELD, projectId, paneId, ms, isHeldMessage);
export const dropHeldQueue = (settings: Settings, projectId: string, paneId: string): void => dropQueue(settings, HELD, projectId, paneId, isHeldMessage);
