import type { AgentEvent, LeadEvent, LeadEventKind, Pane } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import type { Logger } from '../log.js';
import type { Store } from '../store/index.js';
import { findCoordinator } from './coordinator.js';
import { isFollowed } from './coordinatorTools.js';

/** Events arriving within this window become one message. */
export const WINDOW_MS = 2000;
/** Events per message; the rest is reported as "+N more events". */
export const MAX_PER_MESSAGE = 20;
/** Characters of a lead's last reply carried in a `turn` event. */
export const SUMMARY_CHARS = 300;
/** Events held while the coordinator is busy; older ones are counted, not kept. */
const HELD_MAX = 200;

const BUSY = new Set(['starting', 'working', 'awaiting_approval']);
/** Kinds where only the latest event per lead matters (a newer one replaces it). */
const COALESCE = new Set<LeadEventKind>(['approval', 'error', 'exited', 'interrupted', 'quota', 'held']);

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const CLI_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

/** Local HH:MM of a unix-seconds time. */
export function clock(resetsAt: number): string {
  const d = new Date(resetsAt * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** What a lead (or the coordinator) is told when one of its agents hit the CLI's usage limit (B4). */
export function quotaHint(who: string, agent: string, resetsAt: number | undefined): string {
  const cli = CLI_NAME[agent] ?? agent;
  return `${who} hit the ${cli} usage limit${resetsAt !== undefined ? ` (resets at ${clock(resetsAt)})` : ''}. Options: wait until then, or recreate it on another CLI (configure_team_lead / spawn_worker with a different agent). Quadro will not switch CLIs on its own.`;
}

/** Which agent event of a followed lead is reported, and with what text. */
export function leadEventOf(e: AgentEvent): { kind: LeadEventKind; text?: string; resetsAt?: number } | undefined {
  switch (e.type) {
    case 'error':
      if (e.reason !== 'quota') return undefined;
      return { kind: 'quota', text: clip(oneLine(e.message), SUMMARY_CHARS), ...(e.resetsAt !== undefined && { resetsAt: e.resetsAt }) };
    case 'turn.end':
      if (e.reason === 'completed') {
        const text = clip(oneLine(e.lastText), SUMMARY_CHARS);
        return { kind: 'turn', ...(text && { text }) };
      }
      if (e.reason === 'interrupted') return { kind: 'interrupted' };
      return undefined; // errors come as status 'error', with the detail
    case 'status':
      if (e.status === 'awaiting_approval') return { kind: 'approval' };
      if (e.status === 'error') return { kind: 'error', ...(e.detail && { text: clip(oneLine(e.detail), SUMMARY_CHARS) }) };
      if (e.status === 'exited') return { kind: 'exited' };
      return undefined;
    default:
      return undefined;
  }
}

/** Adds `e` to `list`, replacing an older event of the same lead and kind when only the latest matters. */
export function addEvent(list: LeadEvent[], e: LeadEvent): LeadEvent[] {
  const out = COALESCE.has(e.kind) ? list.filter((x) => !(x.paneId === e.paneId && x.kind === e.kind)) : list.slice();
  out.push(e);
  return out;
}

function line(e: LeadEvent): string {
  const who = `[[painel:${e.number}]] "${e.title}" (${e.agent})`;
  switch (e.kind) {
    case 'turn':
      return e.text ? `- ${who} finished its turn. Its reply starts with: "${e.text}"` : `- ${who} finished its turn.`;
    case 'interrupted':
      return `- ${who} was interrupted.`;
    case 'approval':
      return `- ${who} is waiting for the user to approve an action.`;
    case 'error':
      return `- ${who} stopped with an error${e.text ? `: ${e.text}` : '.'}`;
    case 'exited':
      return `- ${who} is no longer running.`;
    case 'quota':
      return `- ${quotaHint(who, e.agent, e.resetsAt)}`;
    case 'held':
      return `- ${who} was paused by its quota limit${e.text ? ` (${e.text})` : ''}. Its new turns wait until the window resets${e.resetsAt !== undefined ? ` at ${clock(e.resetsAt)}` : ''} or the user releases the team. Messages you send it are queued.`;
  }
}

/** Text the coordinator receives. English, like its system prompt. */
export function formatLeadMessage(events: LeadEvent[], more: number): string {
  const head = '[Quadro] Automatic status update from the team leads you follow (sent by Quadro, not by the user):';
  const tail = more > 0 ? [`+${more} more events`] : [];
  return [head, ...events.map(line), ...tail, 'Use read_pane when you need the full result. Report to the user only what matters.'].join('\n');
}

export interface BatcherDeps {
  isBusy(): boolean;
  /** Sends one message. A rejection puts the events back (retried on the next event or idle). */
  deliver(events: LeadEvent[], more: number): Promise<void>;
  windowMs?: number;
  max?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/**
 * Groups lead events of one project: the first event opens a window; when it closes, everything collected
 * goes out as one message, unless the coordinator is busy, then it is held until the coordinator is idle.
 */
export class LeadEventBatcher {
  private open: LeadEvent[] = [];
  private held: LeadEvent[] = [];
  /** Held events dropped for space; added to the "+N" of the next message. */
  private dropped = 0;
  private timer: unknown;
  private delivering = false;
  private disposed = false;
  private readonly windowMs: number;
  private readonly max: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(private readonly d: BatcherDeps) {
    this.windowMs = d.windowMs ?? WINDOW_MS;
    this.max = d.max ?? MAX_PER_MESSAGE;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  push(e: LeadEvent): void {
    if (this.disposed) return;
    this.open = addEvent(this.open, e);
    if (this.timer === undefined) this.timer = this.setTimer(() => this.closeWindow(), this.windowMs);
  }

  /** The coordinator finished a turn: held events can go out now (an open window still waits for its end). */
  coordinatorIdle(): void {
    if (this.timer === undefined) void this.tryDeliver();
  }

  /** Events waiting (open window + held), for tests and diagnostics. */
  pending(): number {
    return this.open.length + this.held.length;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    this.open = [];
    this.held = [];
  }

  private closeWindow(): void {
    this.timer = undefined;
    for (const e of this.open) this.held = addEvent(this.held, e);
    this.open = [];
    if (this.held.length > HELD_MAX) {
      this.dropped += this.held.length - HELD_MAX;
      this.held = this.held.slice(-HELD_MAX);
    }
    void this.tryDeliver();
  }

  private async tryDeliver(): Promise<void> {
    if (this.disposed || this.delivering || this.held.length === 0 || this.d.isBusy()) return;
    const all = this.held;
    const dropped = this.dropped;
    this.held = [];
    this.dropped = 0;
    // The newest events say the most about the current state.
    const shown = all.slice(-this.max);
    const more = all.length - shown.length + dropped;
    this.delivering = true;
    try {
      await this.d.deliver(shown, more);
    } catch {
      if (!this.disposed) {
        this.held = [...all, ...this.held];
        this.dropped += dropped;
      }
    } finally {
      this.delivering = false;
    }
  }
}

type AgentPane = Extract<Pane, { kind: 'agent' }>;

export interface LeadEventsDeps {
  store: Store;
  agents: Pick<AgentManager, 'onEvent' | 'isRunning' | 'state' | 'start' | 'sendAuto'>;
  log: Logger;
  windowMs?: number;
  /** The coordinator is paused by its quota limit (B3): events wait like when it is busy. */
  isHeld?: (paneId: string) => boolean;
}

/**
 * Wires the agents to the coordinators: events of followed team leads are batched per project and delivered
 * to the project's coordinator as automatic `lead.status` messages.
 */
export class LeadEvents {
  private readonly batchers = new Map<string, LeadEventBatcher>();
  private readonly unsubscribe: () => void;
  private disposed = false;

  constructor(private readonly d: LeadEventsDeps) {
    this.unsubscribe = d.agents.onEvent((paneId, e) => this.onEvent(paneId, e));
  }

  /** Stops delivering (daemon shutdown: leads exiting must not wake the coordinator). */
  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    for (const b of this.batchers.values()) b.dispose();
    this.batchers.clear();
  }

  pending(projectId: string): number {
    return this.batchers.get(projectId)?.pending() ?? 0;
  }

  /** The coordinator was released (B3): deliver what waited. */
  wake(projectId: string): void {
    this.batchers.get(projectId)?.coordinatorIdle();
  }

  /** Reports an event Quadro itself raised about a followed lead (e.g. `held`). */
  report(pane: Pane, ev: { kind: LeadEventKind; text?: string; resetsAt?: number }): void {
    if (this.disposed || pane.kind !== 'agent' || pane.config.role !== 'master' || !isFollowed(this.d.store, pane.projectId, pane.id)) return;
    this.batcher(pane.projectId).push({ paneId: pane.id, number: pane.number, title: pane.title, agent: pane.config.agent, ...ev, ts: Date.now() });
  }

  private onEvent(paneId: string, e: AgentEvent): void {
    if (this.disposed) return;
    const pane = this.d.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent') return;
    if (pane.config.role === 'coordinator') {
      if (e.type === 'status' && e.status === 'idle') this.batchers.get(pane.projectId)?.coordinatorIdle();
      return;
    }
    if (pane.config.role !== 'master' || !isFollowed(this.d.store, pane.projectId, pane.id)) return;
    const ev = leadEventOf(e);
    if (!ev) return;
    this.batcher(pane.projectId).push({ paneId: pane.id, number: pane.number, title: pane.title, agent: pane.config.agent, ...ev, ts: Date.now() });
  }

  private batcher(projectId: string): LeadEventBatcher {
    let b = this.batchers.get(projectId);
    if (!b) {
      b = new LeadEventBatcher({
        isBusy: () => this.coordinatorBusy(projectId),
        deliver: (events, more) => this.deliver(projectId, events, more),
        ...(this.d.windowMs !== undefined && { windowMs: this.d.windowMs }),
      });
      this.batchers.set(projectId, b);
    }
    return b;
  }

  private coordinatorBusy(projectId: string): boolean {
    const c = findCoordinator(this.d.store, projectId);
    if (c !== undefined && this.d.isHeld?.(c.id)) return true;
    return c !== undefined && this.d.agents.isRunning(c.id) && BUSY.has(this.d.agents.state(c.id).status);
  }

  /** Drops what no longer means anything: closed panes, and "not running" for a lead that runs again. */
  private relevant(e: LeadEvent): boolean {
    const p = this.d.store.panes.get(e.paneId);
    if (!p || p.kind !== 'agent' || p.config.role !== 'master') return false;
    return !(e.kind === 'exited' && this.d.agents.isRunning(p.id));
  }

  private async deliver(projectId: string, events: LeadEvent[], more: number): Promise<void> {
    if (this.disposed) return;
    const coord = findCoordinator(this.d.store, projectId) as AgentPane | undefined;
    if (!coord) return;
    const live = events.filter((e) => this.relevant(e)).map((e) => this.withCurrentTitle(e));
    if (live.length === 0) return;
    try {
      if (!this.d.agents.isRunning(coord.id)) await this.d.agents.start(coord.id); // resumes its conversation
      await this.d.agents.sendAuto(coord.id, { type: 'lead.status', text: formatLeadMessage(live, more), events: live, more });
    } catch (e) {
      this.d.log.warn('lead events not delivered', { projectId, err: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  private withCurrentTitle(e: LeadEvent): LeadEvent {
    const p = this.d.store.panes.get(e.paneId);
    return p ? { ...e, title: p.title, number: p.number } : e;
  }
}
