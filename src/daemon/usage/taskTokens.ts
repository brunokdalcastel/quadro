import type { TaskTokens as TaskTokensInfo } from '../../shared/protocol.js';
import type { AgentEvent, AgentId } from '../../shared/types.js';
import type { TeamCharter } from '../../shared/teamCharter.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { teamOf } from '../orchestration/teamLimits.js';
import { tokensLabel } from '../../shared/tokens.js';

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined);

/** Codex cumulative count of a thread: input not cached + output. */
const codexCount = (t: Record<string, unknown>): number => Math.max(0, num(t['inputTokens']) - num(t['cachedInputTokens'])) + num(t['outputTokens']);

export interface TurnTokens {
  /** Tokens of the turn; undefined when the CLI reported none (Antigravity, or no usage). */
  tokens: number | undefined;
  /** Codex thread total after this turn, kept to compute the next turn. */
  total?: number;
}

/**
 * Pure (0.10, G6). Claude: `input_tokens + cache_creation_input_tokens + output_tokens` of the turn's `usage`.
 * Codex: the difference of the thread `total` since the previous turn (`inputTokens - cachedInputTokens + outputTokens`);
 * with no previous total (first turn seen since the daemon started) the `last` request is counted.
 */
export function turnTokens(agent: AgentId, usage: unknown, prevTotal?: number): TurnTokens {
  const u = obj(usage);
  if (!u) return { tokens: undefined };
  if (agent === 'claude') {
    const t = num(u['input_tokens']) + num(u['cache_creation_input_tokens']) + num(u['output_tokens']);
    return { tokens: Math.round(t) };
  }
  if (agent === 'codex') {
    const total = obj(u['total']);
    const last = obj(u['last']);
    if (!total) return last ? { tokens: Math.round(codexCount(last)) } : { tokens: undefined };
    const now = codexCount(total);
    if (prevTotal === undefined || now < prevTotal) return { tokens: Math.round(last ? codexCount(last) : 0), total: now };
    return { tokens: Math.round(now - prevTotal), total: now };
  }
  return { tokens: undefined };
}

export { tokensLabel } from '../../shared/tokens.js';

interface Task {
  from: number;
  tokens: number;
  /** Some member reported tokens. */
  seen: boolean;
  extra: number;
  warned: boolean;
}

export const taskTokensKey = (leadId: string): string => `team.tokens.${leadId}`;

export interface TaskTokensDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log?: Pick<Logger, 'warn' | 'info'>;
  charterOf: (leadId: string) => TeamCharter | undefined;
  /** Puts the team on hold (TeamLimitGuard.holdBudget). */
  hold: (leadId: string, label: string) => void;
  /** Sends a Quadro note to the lead's transcript. */
  notice?: (leadId: string, text: string) => void;
  now?: () => number;
}

/**
 * Tokens per team task (0.10, G6). Task = turn of a team lead, from `working` to its `turn.end`; the lead's and its
 * workers' turns ending in that window are added. With `limits.tokenBudget`: 80% warns, 100% holds the team.
 */
export class TaskTokens {
  private readonly tasks = new Map<string, Task>();
  private readonly codexTotals = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly d: TaskTokensDeps) {
    this.now = d.now ?? Date.now;
  }

  onAgentEvent(paneId: string, e: AgentEvent): void {
    if (e.type === 'status' && e.status === 'working') {
      const p = this.d.store.panes.get(paneId);
      if (p?.kind === 'agent' && p.config.role === 'master' && !this.tasks.has(paneId)) {
        this.tasks.set(paneId, { from: this.now(), tokens: 0, seen: false, extra: 0, warned: false });
        this.save(paneId);
      }
      return;
    }
    if (e.type !== 'turn.end') return;
    const p = this.d.store.panes.get(paneId);
    if (!p || p.kind !== 'agent') return;
    const t = turnTokens(p.config.agent, e.usage, this.codexTotals.get(paneId));
    if (t.total !== undefined) this.codexTotals.set(paneId, t.total);
    const lead = p.config.role === 'master' ? p : p.config.role === 'worker' ? teamOf(this.d.store, paneId) : undefined;
    if (!lead || lead.config.role !== 'master') return;
    const task = this.tasks.get(lead.id);
    if (!task) return;
    if (t.tokens !== undefined) {
      task.tokens += t.tokens;
      task.seen = true;
    }
    this.checkBudget(lead.id, task);
    if (p.id === lead.id) this.finish(lead.id, task);
    else this.save(lead.id);
  }

  /** The task's budget with the "+50%" releases. */
  budgetOf(leadId: string, task?: Task): number | undefined {
    const base = this.d.charterOf(leadId)?.limits.tokenBudget;
    return base === undefined ? undefined : base + (task?.extra ?? 0);
  }

  /** "Liberar +50%": half of the task's current budget is added (called by the guard's release). */
  extend(leadId: string): void {
    const task = this.tasks.get(leadId);
    const budget = this.budgetOf(leadId, task);
    if (!task || budget === undefined) return;
    task.extra += Math.round(budget / 2);
    this.save(leadId);
  }

  info(leadId: string): TaskTokensInfo | undefined {
    const live = this.tasks.get(leadId);
    if (live) {
      const budget = this.budgetOf(leadId, live);
      return { tokens: live.seen ? live.tokens : null, active: true, from: live.from, ...(budget !== undefined && { budget }) };
    }
    const last = this.d.store.settings.get<TaskTokensInfo>(taskTokensKey(leadId));
    return last ?? undefined;
  }

  forget(paneId: string): void {
    this.tasks.delete(paneId);
    this.codexTotals.delete(paneId);
    this.d.store.settings.delete(taskTokensKey(paneId));
  }

  private checkBudget(leadId: string, task: Task): void {
    const budget = this.budgetOf(leadId, task);
    if (budget === undefined || !task.seen) return;
    const label = `${tokensLabel(task.tokens)} de ${tokensLabel(budget)} tokens`;
    if (task.tokens >= budget) {
      this.d.hold(leadId, label);
      return;
    }
    if (!task.warned && task.tokens >= budget * 0.8) {
      task.warned = true;
      const lead = this.d.store.panes.get(leadId);
      if (lead) this.d.router.broadcast('notify', { projectId: lead.projectId, paneId: leadId, message: `"${lead.title}" já usou 80% do orçamento da tarefa (${label}).` });
      try {
        this.d.notice?.(leadId, `⚠ Tarefa em 80% do orçamento (${label}). Em 100% o time pausa.`);
      } catch {
        /* pane gone */
      }
    }
  }

  private finish(leadId: string, task: Task): void {
    this.tasks.delete(leadId);
    const lead = this.d.store.panes.get(leadId);
    const budget = this.budgetOf(leadId, task);
    const info: TaskTokensInfo = { tokens: task.seen ? task.tokens : null, active: false, from: task.from, ...(budget !== undefined && { budget }) };
    this.d.store.settings.set(taskTokensKey(leadId), info);
    if (lead) tryRecordEvent(this.d.store, this.d.log, lead, 'task.tokens', { tokens: info.tokens, ...(budget !== undefined && { budget }) }, this.now());
    this.broadcast(leadId);
  }

  private save(leadId: string): void {
    const info = this.info(leadId);
    if (info) this.d.store.settings.set(taskTokensKey(leadId), info);
    this.broadcast(leadId);
  }

  private broadcast(leadId: string): void {
    const lead = this.d.store.panes.get(leadId);
    if (lead) this.d.router.broadcast('team.tokens', { projectId: lead.projectId, teamId: leadId });
  }
}
