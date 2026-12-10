import type { AgentStatus, Pane } from '../../shared/types.js';
import type { ExplorerPrefs } from '../../shared/protocol.js';

/** What the status dot of an explorer row shows (no dot for `idle`). */
export type RowState = 'awaiting' | 'working' | 'unread' | 'idle';

/** Status-grouped order: awaiting approval → working → unread → idle. */
const RANK: Record<RowState, number> = { awaiting: 0, working: 1, unread: 2, idle: 3 };

export const ROW_STATE_LABEL: Record<RowState, string> = {
  awaiting: 'aguardando aprovação',
  working: 'trabalhando',
  unread: 'terminou um turno (não lido)',
  idle: 'ocioso',
};

/** Short label of a worker's function; undefined for the default implementer and non-agents. */
export function workerRoleLabel(p: Pane): string | undefined {
  if (p.kind !== 'agent') return undefined;
  if (p.config.workerRole === 'reviewer') return 'revisa · só leitura';
  if (p.config.workerRole === 'investigator') return 'investiga · só leitura';
  return undefined;
}

export interface ExplorerContext {
  status: Record<string, AgentStatus>;
  unread: Record<string, boolean>;
  /** Last status change per pane (ms); falls back to the pane's creation time. */
  activity: Record<string, number>;
}

/** A top-level row: a team lead with its members, or a loose pane. */
export interface ExplorerNode {
  pane: Pane;
  /** Workers, terminals and notes owned by the lead (empty for loose panes). */
  members: Pane[];
  /** Most urgent state among the row and its members. */
  state: RowState;
  /** Latest activity among the row and its members. */
  activity: number;
}

export function rowState(status: AgentStatus | undefined, unread: boolean): RowState {
  if (status === 'awaiting_approval') return 'awaiting';
  if (status === 'working' || status === 'starting') return 'working';
  return unread ? 'unread' : 'idle';
}

export function paneState(p: Pane, ctx: ExplorerContext): RowState {
  return p.kind === 'agent' ? rowState(ctx.status[p.id], ctx.unread[p.id] === true) : 'idle';
}

const mostUrgent = (states: RowState[]): RowState => states.reduce((a, b) => (RANK[b] < RANK[a] ? b : a), 'idle');
const activityOf = (p: Pane, ctx: ExplorerContext): number => ctx.activity[p.id] ?? p.createdAt;
const isLead = (p: Pane): boolean => p.kind === 'agent' && p.config.role === 'master';

/** Groups the visible panes into team rows (lead + members) and loose rows. Labels and hidden panes are left out. */
export function buildTree(panes: Pane[], ctx: ExplorerContext): ExplorerNode[] {
  const visible = panes.filter((p) => !p.hidden && p.kind !== 'label');
  const leadIds = new Set(visible.filter(isLead).map((p) => p.id));
  const nodes: ExplorerNode[] = [];
  for (const p of visible) {
    if (isLead(p)) {
      const members = visible.filter((m) => m.ownerPaneId === p.id).sort((a, b) => a.number - b.number);
      const all = [p, ...members];
      nodes.push({
        pane: p,
        members,
        state: mostUrgent(all.map((x) => paneState(x, ctx))),
        activity: Math.max(...all.map((x) => activityOf(x, ctx))),
      });
    } else if (p.ownerPaneId === undefined || !leadIds.has(p.ownerPaneId)) {
      nodes.push({ pane: p, members: [], state: paneState(p, ctx), activity: activityOf(p, ctx) });
    }
  }
  return nodes;
}

/** Status-grouped order (newest activity first within a group), or the saved manual order (new rows at the end). */
export function sortNodes(nodes: ExplorerNode[], prefs: ExplorerPrefs): ExplorerNode[] {
  const byNumber = (a: ExplorerNode, b: ExplorerNode) => a.pane.number - b.pane.number;
  if (prefs.manual) {
    const idx = new Map(prefs.order.map((id, i) => [id, i]));
    const at = (n: ExplorerNode) => idx.get(n.pane.id) ?? Number.MAX_SAFE_INTEGER;
    return [...nodes].sort((a, b) => at(a) - at(b) || byNumber(a, b));
  }
  return [...nodes].sort((a, b) => RANK[a.state] - RANK[b.state] || b.activity - a.activity || byNumber(a, b));
}

/** Moves `dragId` to just before `beforeId` (or to the end when null), starting from the order shown. */
export function moveInOrder(shown: string[], dragId: string, beforeId: string | null): string[] {
  if (dragId === beforeId) return shown;
  const rest = shown.filter((id) => id !== dragId);
  const i = beforeId === null ? -1 : rest.indexOf(beforeId);
  if (i < 0) return [...rest, dragId];
  return [...rest.slice(0, i), dragId, ...rest.slice(i)];
}

const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Whether a pane matches the search text: title (ignoring case/accents) or number (`7` or `#7`). */
export function matchesQuery(p: Pane, query: string): boolean {
  const q = fold(query.trim());
  if (q === '') return true;
  const num = /^#?(\d+)$/.exec(q);
  if (num) return String(p.number) === num[1];
  return fold(p.title).includes(q);
}

/** Keeps rows whose pane or any member matches; a team that matches only through members shows just those. */
export function filterNodes(nodes: ExplorerNode[], query: string): ExplorerNode[] {
  if (query.trim() === '') return nodes;
  const out: ExplorerNode[] = [];
  for (const n of nodes) {
    if (matchesQuery(n.pane, query)) out.push(n);
    else {
      const members = n.members.filter((m) => matchesQuery(m, query));
      if (members.length > 0) out.push({ ...n, members });
    }
  }
  return out;
}

/**
 * Unread bookkeeping on a status change: a pane becomes unread when it finishes a turn
 * (working → idle/error) while it is not the focused pane.
 */
export function nextUnread(
  unread: Record<string, boolean>,
  paneId: string,
  prev: AgentStatus | undefined,
  next: AgentStatus,
  focusedId: string | undefined,
): Record<string, boolean> {
  const finished = (prev === 'working' || prev === 'awaiting_approval') && (next === 'idle' || next === 'error');
  if (!finished || paneId === focusedId || unread[paneId]) return unread;
  return { ...unread, [paneId]: true };
}

/** Clears the unread mark of the focused pane. */
export function clearUnread(unread: Record<string, boolean>, paneId: string | undefined): Record<string, boolean> {
  if (paneId === undefined || !unread[paneId]) return unread;
  const { [paneId]: _drop, ...rest } = unread;
  return rest;
}
