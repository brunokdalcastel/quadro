import { TeamHoldSchema, TeamLimitSchema, type AgentEvent, type LeadEventKind, type MessageFrom, type Pane, type TeamHold, type TeamLimit } from '../../shared/types.js';
import type { UsageEntry, UsageWindow } from '../../shared/usage.js';
import type { AgentManager } from '../agents/agentManager.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { clock } from './leadEvents.js';
import { pushHeldMessage, readHeldQueue, requeueHeldMessages, takeHeldMessages, dropHeldQueue, type HeldMessage } from './leadQueue.js';

/** Team quota limits (B3). The quota belongs to the account: other teams of the same CLI use the same window. */

type AgentPane = Extract<Pane, { kind: 'agent' }>;
export const limitKey = (paneId: string): string => `team.limit.${paneId}`;
export const holdKey = (paneId: string): string => `team.hold.${paneId}`;
const BUSY = new Set(['starting', 'working', 'awaiting_approval']);
const SEPARATOR = '\n\n---\n\n';
const CLI_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

/** Usage of a window now: one whose reset time passed counts as empty (Claude reports only during turns). */
export function windowUsed(w: UsageWindow, now: number): number {
  return w.resetsAt !== undefined && w.resetsAt * 1000 <= now ? 0 : w.used;
}

export type HoldDecision = 'hold' | 'release' | 'none';

/**
 * Pure rule. Over the limit with no release in force → `hold`. Held and the window renewed (reset time passed or
 * usage under the limit) → `release`. A release by the user lasts until the window resets (`released.until`), or,
 * without a reset time, until usage drops under the limit.
 */
export function evaluateHold(limit: TeamLimit, windows: UsageWindow[], hold: TeamHold | undefined, now: number): HoldDecision {
  const w = windows.find((x) => x.id === limit.windowId);
  if (hold?.held) {
    if (hold.resetsAt !== undefined && hold.resetsAt * 1000 <= now) return 'release';
    if (w && windowUsed(w, now) < limit.threshold) return 'release';
    return 'none';
  }
  if (!w || windowUsed(w, now) < limit.threshold) return 'none';
  const r = hold?.released;
  if (r && (r.until === undefined || r.until * 1000 > now)) return 'none';
  return 'hold';
}

/** Short description of the limit for the UI and the agents, e.g. "Claude 5 h ≥ 80%". */
export function limitLabel(limit: TeamLimit, w: UsageWindow | undefined): string {
  return `${CLI_LABEL[limit.agent] ?? limit.agent} ${w?.label ?? limit.windowId} ≥ ${Math.round(limit.threshold * 100)}%`;
}

/** The team a pane belongs to: a lead or the coordinator is its own team; a worker belongs to its lead. */
export function teamOf(store: Pick<Store, 'panes'>, paneId: string): AgentPane | undefined {
  let p = store.panes.get(paneId);
  for (let i = 0; i < 20 && p; i++) {
    if (p.kind === 'agent' && (p.config.role === 'master' || p.config.role === 'coordinator')) return p;
    if (p.ownerPaneId === undefined) return undefined;
    p = store.panes.get(p.ownerPaneId);
  }
  return undefined;
}

export function readLimit(store: Pick<Store, 'settings'>, paneId: string): TeamLimit | undefined {
  const r = TeamLimitSchema.safeParse(store.settings.get<unknown>(limitKey(paneId)));
  return r.success ? r.data : undefined;
}

export function readHold(store: Pick<Store, 'settings'>, paneId: string): TeamHold | undefined {
  const r = TeamHoldSchema.safeParse(store.settings.get<unknown>(holdKey(paneId)));
  return r.success ? r.data : undefined;
}

export class TeamLimitError extends Error {}

export interface TeamLimitGuardDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  agents: Pick<AgentManager, 'onEvent' | 'isRunning' | 'state' | 'start' | 'send' | 'notice'>;
  usage: { list(): UsageEntry[] };
  log: Logger;
  /** Reports `held` to the project coordinator (lead events). */
  report?: (pane: Pane, ev: { kind: LeadEventKind; text?: string; resetsAt?: number }) => void;
  /** A team was released: other queues for it (coordinator → lead, lead events) can go out. */
  onRelease?: (team: AgentPane) => void;
  /** A held message is about to reach a worker (the lead's waits must see the new turn). */
  onDeliver?: (pane: AgentPane) => void;
  /** "Liberar +50%" on a budget hold: adds half the budget to the current task (0.10, G6). */
  extendBudget?: (teamId: string) => void;
  now?: () => number;
}

/**
 * Holds new turns of a team whose quota limit was crossed and delivers them when the window renews or the user
 * releases the team. The turn in progress is never interrupted.
 */
export class TeamLimitGuard {
  private timer: NodeJS.Timeout | undefined;
  private readonly unsubscribe: () => void;
  private readonly now: () => number;

  constructor(private readonly d: TeamLimitGuardDeps) {
    this.now = d.now ?? Date.now;
    this.unsubscribe = d.agents.onEvent((paneId, e) => this.onAgentEvent(paneId, e));
  }

  start(everyMs = 30_000): void {
    this.evaluateAll();
    this.timer = setInterval(() => this.evaluateAll(), everyMs);
    this.timer.unref();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.unsubscribe();
  }

  /** Whether the team of `paneId` is held. */
  isHeld(paneId: string): boolean {
    const t = teamOf(this.d.store, paneId);
    return t !== undefined && readHold(this.d.store, t.id)?.held === true;
  }

  teamOf(paneId: string): AgentPane | undefined {
    return teamOf(this.d.store, paneId);
  }

  /** What the UI shows for a pane: its team, the team's limit and hold, and the messages held for this pane. */
  info(paneId: string) {
    const team = teamOf(this.d.store, paneId);
    const pane = this.d.store.panes.get(paneId);
    const queued = pane ? (readHeldQueue(this.d.store.settings, pane.projectId)[paneId] ?? []) : [];
    if (!team) return { teamId: null, limit: null, hold: null, available: false, reason: 'só líderes de time e o Coordenador têm limite', queued };
    const available = team.config.agent !== 'antigravity';
    return {
      teamId: team.id,
      limit: readLimit(this.d.store, team.id) ?? null,
      hold: readHold(this.d.store, team.id) ?? null,
      available,
      ...(!available && { reason: 'Limite indisponível para Antigravity' }),
      queued,
    };
  }

  setLimit(paneId: string, limit: TeamLimit | null): void {
    const p = this.d.store.panes.get(paneId);
    if (!p || p.kind !== 'agent' || (p.config.role !== 'master' && p.config.role !== 'coordinator')) throw new TeamLimitError('só líderes de time e o Coordenador têm limite');
    if (limit === null) {
      this.d.store.settings.delete(limitKey(paneId));
      const h = readHold(this.d.store, paneId);
      if (h?.reason === 'budget') return this.broadcast(p); // the budget hold is not the quota limit's
      this.d.store.settings.delete(holdKey(paneId));
      if (h?.held) this.afterRelease(p);
      else this.broadcast(p);
      return;
    }
    if (limit.agent === 'antigravity') throw new TeamLimitError('Limite indisponível para Antigravity');
    this.d.store.settings.set(limitKey(paneId), limit);
    // A new limit starts fresh: an earlier release does not carry over.
    const h = readHold(this.d.store, paneId);
    if (h && !h.held && h.reason !== 'budget') this.d.store.settings.delete(holdKey(paneId));
    this.broadcast(p);
    this.evaluate(p);
  }

  /** "Liberar": releases until the window resets. */
  release(paneId: string): void {
    const team = teamOf(this.d.store, paneId);
    if (!team) throw new TeamLimitError('o painel não pertence a um time');
    const h = readHold(this.d.store, team.id);
    if (!h?.held) return;
    if (h.reason === 'budget') {
      this.d.extendBudget?.(team.id);
      this.d.store.settings.delete(holdKey(team.id));
      this.d.log.info('team budget released by the user (+50%)', { teamId: team.id });
      this.afterRelease(team, { reason: 'budget' });
      return;
    }
    this.d.store.settings.set(holdKey(team.id), { ...h, held: false, released: h.resetsAt !== undefined ? { until: h.resetsAt } : {} } satisfies TeamHold);
    this.d.log.info('team released by the user', { teamId: team.id });
    this.afterRelease(team);
  }

  /**
   * Holds the team because its task reached the token budget (0.10, G6). Same mechanism as the quota limit: the turn
   * in progress goes on, new turns are held and spawn_worker is refused. Only the user releases it (+50%).
   */
  holdBudget(teamId: string, label: string): void {
    const team = teamOf(this.d.store, teamId);
    if (!team || readHold(this.d.store, team.id)?.held) return;
    const h: TeamHold = { held: true, since: this.now(), windowId: 'budget', label, reason: 'budget' };
    this.d.store.settings.set(holdKey(team.id), h);
    this.d.log.info('team held by its token budget', { teamId: team.id, label });
    this.d.router.broadcast('notify', {
      projectId: team.projectId,
      paneId: team.id,
      message: `"${team.title}" pausado pelo orçamento da tarefa (${label}). Novos turnos ficam retidos até você liberar.`,
      action: { label: 'Liberar +50%', method: 'team.releaseBudget', paneId: team.id },
    });
    try {
      this.d.agents.notice(team.id, `⏸ Time pausado pelo orçamento da tarefa (${label}). O turno em andamento continua; mensagens novas ficam retidas.`);
    } catch (e) {
      this.d.log.warn('hold notice failed', { err: e instanceof Error ? e.message : String(e) });
    }
    this.d.report?.(team, { kind: 'held', text: `orçamento da tarefa (${label})` });
    tryRecordEvent(this.d.store, this.d.log, team, 'team.held', { label, reason: 'budget' }, this.now());
    this.broadcast(team);
  }

  /** Queues a message for `target` while its team is held; returns its position. */
  enqueue(target: Pane, text: string, from?: MessageFrom): number {
    const m: HeldMessage = { text, ts: this.now(), ...(from && { from }) };
    const position = pushHeldMessage(this.d.store.settings, target.projectId, target.id, m);
    const team = teamOf(this.d.store, target.id);
    if (team) this.broadcast(team);
    return position;
  }

  /** A pane was closed (it is already gone from the store): its limit, hold and held messages go too. */
  forget(paneId: string): void {
    this.d.store.settings.delete(limitKey(paneId));
    this.d.store.settings.delete(holdKey(paneId));
    for (const p of this.d.store.projects.listOpen()) dropHeldQueue(this.d.store.settings, p.id, paneId);
  }

  /** Checks every team with a limit (on each usage update and on a timer, for windows that reset silently). */
  evaluateAll(): void {
    for (const project of this.d.store.projects.listOpen()) {
      for (const p of this.d.store.panes.listByProject(project.id)) {
        if (p.kind === 'agent' && (p.config.role === 'master' || p.config.role === 'coordinator')) this.evaluate(p);
      }
    }
  }

  private windowsOf(agent: string): UsageWindow[] {
    return this.d.usage.list().find((e) => e.agent === agent && e.kind === 'quota')?.windows ?? [];
  }

  private evaluate(team: AgentPane): void {
    const limit = readLimit(this.d.store, team.id);
    if (!limit) return;
    const now = this.now();
    const windows = this.windowsOf(limit.agent);
    const hold = readHold(this.d.store, team.id);
    if (hold?.reason === 'budget') return; // the quota never releases a budget hold
    const w = windows.find((x) => x.id === limit.windowId);
    // Usage dropped under the limit: a past release is no longer needed.
    if (hold && !hold.held && hold.released && w && windowUsed(w, now) < limit.threshold) this.d.store.settings.delete(holdKey(team.id));
    const decision = evaluateHold(limit, windows, hold, now);
    if (decision === 'hold') this.hold(team, limit, w);
    else if (decision === 'release') {
      this.d.store.settings.delete(holdKey(team.id));
      this.d.log.info('team released: quota window renewed', { teamId: team.id });
      this.afterRelease(team);
    }
  }

  private hold(team: AgentPane, limit: TeamLimit, w: UsageWindow | undefined): void {
    const label = limitLabel(limit, w);
    const h: TeamHold = {
      held: true,
      since: this.now(),
      windowId: limit.windowId,
      label,
      ...(w && { used: w.used }),
      ...(w?.resetsAt !== undefined && { resetsAt: w.resetsAt }),
    };
    this.d.store.settings.set(holdKey(team.id), h);
    this.d.log.info('team held by its quota limit', { teamId: team.id, label });
    const until = h.resetsAt !== undefined ? ` · libera às ${clock(h.resetsAt)}` : '';
    this.d.router.broadcast('notify', { projectId: team.projectId, paneId: team.id, message: `"${team.title}" pausado pelo limite (${label})${until}. Novos turnos ficam retidos até a janela renovar ou você liberar.` });
    try {
      this.d.agents.notice(team.id, `⏸ Time pausado pelo limite (${label})${until}. O turno em andamento continua; mensagens novas ficam retidas.`);
    } catch (e) {
      this.d.log.warn('hold notice failed', { err: e instanceof Error ? e.message : String(e) });
    }
    this.d.report?.(team, { kind: 'held', text: label, ...(h.resetsAt !== undefined && { resetsAt: h.resetsAt }) });
    tryRecordEvent(this.d.store, this.d.log, team, 'team.held', { label, ...(h.resetsAt !== undefined && { resetsAt: h.resetsAt }) }, this.now());
    this.broadcast(team);
  }

  private afterRelease(team: AgentPane, data: Record<string, unknown> = {}): void {
    this.broadcast(team);
    tryRecordEvent(this.d.store, this.d.log, team, 'team.released', data, this.now());
    try {
      this.d.agents.notice(team.id, '▶ Time liberado: as mensagens retidas seguem agora.');
    } catch {
      /* pane gone */
    }
    for (const id of this.membersWithQueue(team)) void this.deliver(id);
    this.d.onRelease?.(team);
  }

  private membersWithQueue(team: AgentPane): string[] {
    const q = readHeldQueue(this.d.store.settings, team.projectId);
    return Object.keys(q).filter((id) => teamOf(this.d.store, id)?.id === team.id);
  }

  private broadcast(team: AgentPane): void {
    this.d.router.broadcast('team.hold', { projectId: team.projectId, teamId: team.id, held: readHold(this.d.store, team.id)?.held === true });
  }

  private onAgentEvent(paneId: string, e: AgentEvent): void {
    if (e.type !== 'status' || e.status !== 'idle') return;
    const p = this.d.store.panes.get(paneId);
    if (!p || !(readHeldQueue(this.d.store.settings, p.projectId)[paneId]?.length)) return;
    setTimeout(() => void this.deliver(paneId), 0);
  }

  /** Sends what was held for a pane, joined in one message, when its team is free and the pane is idle. */
  private async deliver(paneId: string): Promise<void> {
    const p = this.d.store.panes.get(paneId);
    if (!p || p.kind !== 'agent' || this.isHeld(paneId)) return;
    if (this.d.agents.isRunning(paneId) && BUSY.has(this.d.agents.state(paneId).status)) return; // its next idle
    const msgs = takeHeldMessages(this.d.store.settings, p.projectId, paneId);
    if (msgs.length === 0) return;
    const from = msgs.every((m) => m.from?.paneId === msgs[0]?.from?.paneId) ? msgs[0]?.from : undefined;
    try {
      if (!this.d.agents.isRunning(paneId)) await this.d.agents.start(paneId);
      if (p.config.role === 'worker') this.d.onDeliver?.(p);
      await this.d.agents.send(paneId, msgs.map((m) => m.text).join(SEPARATOR), undefined, from);
    } catch (e) {
      requeueHeldMessages(this.d.store.settings, p.projectId, paneId, msgs);
      this.d.log.warn('held messages not delivered', { paneId, err: e instanceof Error ? e.message : String(e) });
    }
    const team = teamOf(this.d.store, paneId);
    if (team) this.broadcast(team);
  }
}
