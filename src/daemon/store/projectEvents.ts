import type { AgentEvent, Pane, ProjectEvent, ProjectEventKind } from '../../shared/types.js';
import type { Logger } from '../log.js';
import type { Store } from './index.js';

const TEXT_CAP = 300;

function clip(s: string): string {
  return s.length > TEXT_CAP ? `${s.slice(0, TEXT_CAP)}…` : s;
}

/** The team a pane belongs to: a lead or the coordinator is its own team; a worker belongs to its lead. */
export function teamIdOf(store: Pick<Store, 'panes'>, pane: Pane): string | undefined {
  let p: Pane | undefined = pane;
  for (let i = 0; i < 20 && p; i++) {
    if (p.kind === 'agent' && (p.config.role === 'master' || p.config.role === 'coordinator')) return p.id;
    if (p.ownerPaneId === undefined) return undefined;
    p = store.panes.get(p.ownerPaneId);
  }
  return undefined;
}

/** Appends an event of `pane` to its project's log, with a copy of its number, title and team. */
export function recordEvent(store: Pick<Store, 'panes' | 'events'>, pane: Pane, kind: ProjectEventKind, data: Record<string, unknown> = {}, now = Date.now()): ProjectEvent {
  const teamId = teamIdOf(store, pane);
  return store.events.append({
    projectId: pane.projectId,
    ts: now,
    kind,
    paneId: pane.id,
    paneNumber: pane.number,
    paneTitle: pane.title,
    ...(teamId !== undefined && { teamId }),
    data,
  });
}

/** What an agent event adds to the log, given whether the pane is already in a turn. Pure. */
export function eventOf(e: AgentEvent, inTurn: boolean): { kind: ProjectEventKind; data: Record<string, unknown> } | undefined {
  switch (e.type) {
    case 'status':
      return e.status === 'working' && !inTurn ? { kind: 'turn.started', data: {} } : undefined;
    case 'turn.end':
      if (e.reason === 'interrupted') return { kind: 'turn.interrupted', data: {} };
      return { kind: 'turn.completed', data: { ...(e.reason === 'error' && { reason: 'error' }), ...(e.lastText && { text: clip(e.lastText) }) } };
    case 'approval.request':
      return { kind: 'approval.requested', data: { approvalId: e.approvalId, title: clip(e.title) } };
    case 'approval.resolved':
      return { kind: 'approval.resolved', data: { approvalId: e.approvalId, decision: e.decision } };
    case 'error':
      return e.reason === 'quota'
        ? { kind: 'quota', data: { text: clip(e.message), ...(e.resetsAt !== undefined && { resetsAt: e.resetsAt }) } }
        : { kind: 'error', data: { text: clip(e.message) } };
    default:
      return undefined;
  }
}

/** Turns agent events into project events. Feed it from `AgentManager.onEvent`. */
export class ProjectEventRecorder {
  private readonly inTurn = new Set<string>();

  constructor(private readonly d: { store: Store; log: Logger; now?: () => number }) {}

  onAgentEvent(paneId: string, e: AgentEvent): void {
    const ev = eventOf(e, this.inTurn.has(paneId));
    if (e.type === 'status') {
      if (e.status === 'working') this.inTurn.add(paneId);
      else if (e.status !== 'awaiting_approval') this.inTurn.delete(paneId);
    }
    if (e.type === 'turn.end') this.inTurn.delete(paneId);
    if (ev) this.record(paneId, ev.kind, ev.data);
  }

  /** Records `kind` for a pane that still exists (unknown panes are ignored). */
  record(paneId: string, kind: ProjectEventKind, data: Record<string, unknown> = {}): void {
    const pane = this.d.store.panes.get(paneId);
    if (!pane) return;
    this.recordPane(pane, kind, data);
  }

  recordPane(pane: Pane, kind: ProjectEventKind, data: Record<string, unknown> = {}): void {
    tryRecordEvent(this.d.store, this.d.log, pane, kind, data, this.d.now?.());
  }

  /** A pane was closed: forget its turn state. */
  forget(paneId: string): void {
    this.inTurn.delete(paneId);
  }
}

/** `recordEvent` that never throws (the log is best effort; a failure is only logged). */
export function tryRecordEvent(
  store: Pick<Store, 'panes' | 'events'>,
  log: Pick<Logger, 'warn'> | undefined,
  pane: Pane,
  kind: ProjectEventKind,
  data: Record<string, unknown> = {},
  now = Date.now(),
): void {
  try {
    recordEvent(store, pane, kind, data, now);
  } catch (err) {
    log?.warn('project event not recorded', { paneId: pane.id, kind, err: err instanceof Error ? err.message : String(err) });
  }
}

/** Data of `pane.created` / `pane.closed`: what kind of pane it was. */
export function paneEventData(pane: Pane): Record<string, unknown> {
  return pane.kind === 'agent' ? { paneKind: pane.kind, agent: pane.config.agent, role: pane.config.role } : { paneKind: pane.kind };
}

/**
 * Records an event of a project that may have no pane (a connector shared by the whole project).
 * With a pane that still exists it carries the pane's number, title and team, like {@link recordEvent}. Never throws.
 */
export function tryRecordProjectEvent(
  store: Pick<Store, 'panes' | 'events'>,
  log: Pick<Logger, 'warn'> | undefined,
  projectId: string,
  paneId: string | undefined,
  kind: ProjectEventKind,
  data: Record<string, unknown> = {},
  now = Date.now(),
): void {
  const pane = paneId !== undefined ? store.panes.get(paneId) : undefined;
  if (pane && pane.projectId === projectId) {
    tryRecordEvent(store, log, pane, kind, data, now);
    return;
  }
  try {
    store.events.append({ projectId, ts: now, kind, data });
  } catch (err) {
    log?.warn('project event not recorded', { projectId, kind, err: err instanceof Error ? err.message : String(err) });
  }
}
