import type { ProjectEvent } from '../../shared/types.js';
import type { TeamCharter } from '../../shared/teamCharter.js';
import { tokensLabel } from '../../shared/tokens.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import type { CriteriaTally } from '../receipts/teamDone.js';

const DAY_MS = 86_400_000;

/** What the timeline of a team says since its last review (0.10, G8). */
export interface TeamReview {
  tasks: number;
  tokensAvg?: number;
  tokensMax?: number;
  /** Workers whose correction cap was hit, by pane number. */
  capped: { paneNumber: number; count: number }[];
  ruleBlocked: number;
  ruleFlagged: number;
  alarms: number;
  handoffs: { total: number; missing: number; blocked: number };
  criteria: CriteriaTally;
  /** Fixed-rule suggestions, in Portuguese for the user. The review never changes the team by itself. */
  suggestions: string[];
}

/**
 * Pure (0.10, G8). Reads the team's events since the last review and suggests by fixed rules, never by an LLM.
 * `budget`: the charter's token budget, for the "average above 70%" rule.
 */
export function teamReview(events: ProjectEvent[], budget: number | undefined, criteria: CriteriaTally = { proved: 0, failed: 0, notRun: 0 }): TeamReview {
  const tokens = events.filter((e) => e.kind === 'task.tokens').map((e) => e.data['tokens']).filter((t): t is number => typeof t === 'number');
  const tasks = events.filter((e) => e.kind === 'task.tokens').length;
  const cappedBy = new Map<number, number>();
  for (const e of events) if (e.kind === 'retry.capped' && e.paneNumber !== undefined) cappedBy.set(e.paneNumber, (cappedBy.get(e.paneNumber) ?? 0) + 1);
  const capped = [...cappedBy].map(([paneNumber, count]) => ({ paneNumber, count })).sort((a, b) => a.paneNumber - b.paneNumber);
  const handoffs = events.filter((e) => e.kind === 'handoff');
  const h = { total: handoffs.length, missing: handoffs.filter((e) => e.data['missing'] === true).length, blocked: handoffs.filter((e) => e.data['status'] === 'blocked').length };
  const alarms = events.filter((e) => e.kind === 'alarm').length;
  const tokensAvg = tokens.length > 0 ? Math.round(tokens.reduce((a, b) => a + b, 0) / tokens.length) : undefined;
  const tokensMax = tokens.length > 0 ? Math.max(...tokens) : undefined;

  const suggestions: string[] = [];
  for (const c of capped) if (c.count >= 2) suggestions.push(`O worker ${c.paneNumber} bateu o teto de correções ${c.count} vezes: dividir a tarefa ou trocar o modelo dele.`);
  if (h.total > 0 && h.missing / h.total >= 0.3) suggestions.push(`${h.missing} de ${h.total} handoffs faltaram: reforçar a saída de cada papel na ficha.`);
  if (criteria.proved + criteria.failed + criteria.notRun === 0) suggestions.push('Nenhum critério de comando foi conferido: adicionar um critério de comando na ficha (por exemplo, npm test).');
  else if (criteria.notRun > criteria.proved) suggestions.push(`${criteria.notRun} critérios não rodaram: lembrar o líder de rodar os testes antes de encerrar.`);
  if (budget !== undefined && tokensAvg !== undefined && tokensAvg > budget * 0.7) suggestions.push(`A tarefa média usou ${tokensLabel(tokensAvg)} de ${tokensLabel(budget)} tokens: rever o orçamento ou usar workers enxutos.`);
  if (alarms >= 2) suggestions.push(`${alarms} alarmes de ausência: dividir tarefas longas.`);
  if (h.blocked >= 2) suggestions.push(`${h.blocked} handoffs vieram bloqueados: ver o que trava o time e registrar a decisão.`);

  return {
    tasks,
    ...(tokensAvg !== undefined && { tokensAvg }),
    ...(tokensMax !== undefined && { tokensMax }),
    capped,
    ruleBlocked: events.filter((e) => e.kind === 'rule.blocked').length,
    ruleFlagged: events.filter((e) => e.kind === 'rule.flagged').length,
    alarms,
    handoffs: h,
    criteria,
    suggestions,
  };
}

/** One-line summary for the transcript notice and the footer. */
export function reviewSummary(r: TeamReview): string {
  const parts = [`${r.tasks} ${r.tasks === 1 ? 'tarefa' : 'tarefas'}`];
  if (r.tokensAvg !== undefined) parts.push(`média de ${tokensLabel(r.tokensAvg)} tokens (máx. ${tokensLabel(r.tokensMax ?? r.tokensAvg)})`);
  parts.push(`critérios: ${r.criteria.proved} provados, ${r.criteria.failed} falhos, ${r.criteria.notRun} não rodados`);
  if (r.handoffs.total > 0) parts.push(`handoffs: ${r.handoffs.missing} faltando, ${r.handoffs.blocked} bloqueados`);
  if (r.ruleBlocked + r.ruleFlagged > 0) parts.push(`regras: ${r.ruleBlocked} barradas, ${r.ruleFlagged} flagradas`);
  if (r.alarms > 0) parts.push(`${r.alarms} alarmes`);
  return parts.join(' · ');
}

export interface ReviewState {
  /** Start of the period (last review, or the first task seen). */
  since: number;
  tasks: number;
  due: boolean;
}

export const reviewKey = (leadId: string): string => `team.review.${leadId}`;

export interface TeamReviewsDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  log?: Pick<Logger, 'warn' | 'info'>;
  charterOf: (leadId: string) => TeamCharter | undefined;
  criteria: { tally(leadId: string): CriteriaTally; resetTally(leadId: string): void };
  notice?: (leadId: string, text: string) => void;
  /** "Marcar como revisado" with a note records a decision in the project memory (G5). */
  decide?: (leadId: string, decision: string) => void;
  now?: () => number;
}

/**
 * Periodic review of a team with a charter (0.10, G8): counts finished tasks (`task.tokens`) and comes due after
 * `review.everyTasks` tasks or `review.everyDays` days, whichever first. Only the user marks it reviewed.
 */
export class TeamReviews {
  private readonly now: () => number;
  private readonly unsubscribe: () => void;

  constructor(private readonly d: TeamReviewsDeps) {
    this.now = d.now ?? Date.now;
    this.unsubscribe = d.store.events.onAppend((e) => {
      if (e.kind === 'task.tokens' && e.paneId !== undefined) this.onTask(e.paneId, e.ts);
    });
  }

  dispose(): void {
    this.unsubscribe();
  }

  state(leadId: string): ReviewState | undefined {
    return this.d.store.settings.get<ReviewState>(reviewKey(leadId)) ?? undefined;
  }

  /** What the footer shows: the review counts and, when due, the summary and the suggestions. */
  info(leadId: string): { due: boolean; tasks: number; since: number; summary?: string; suggestions?: string[] } | undefined {
    const charter = this.d.charterOf(leadId);
    const st = this.state(leadId);
    if (!charter || !st) return undefined;
    if (!st.due) return { due: false, tasks: st.tasks, since: st.since };
    const r = this.review(leadId, st.since, charter);
    return { due: true, tasks: st.tasks, since: st.since, summary: reviewSummary(r), suggestions: r.suggestions };
  }

  /** "Marcar como revisado": resets the counter; a note becomes a decision. Records `team.reviewed`. */
  markReviewed(leadId: string, note?: string): void {
    const lead = this.d.store.panes.get(leadId);
    const st = this.state(leadId);
    if (!lead || !st) return;
    const n = note?.trim();
    if (n) this.d.decide?.(leadId, n);
    tryRecordEvent(this.d.store, this.d.log, lead, 'team.reviewed', { tasks: st.tasks, ...(n && { note: n.slice(0, 200) }) }, this.now());
    this.d.store.settings.set(reviewKey(leadId), { since: this.now(), tasks: 0, due: false } satisfies ReviewState);
    this.d.criteria.resetTally(leadId);
    this.broadcast(lead.projectId, leadId);
  }

  forget(leadId: string): void {
    this.d.store.settings.delete(reviewKey(leadId));
  }

  private review(leadId: string, since: number, charter: TeamCharter): TeamReview {
    const lead = this.d.store.panes.get(leadId);
    const events = lead ? this.d.store.events.list(lead.projectId, { teamId: leadId, limit: 500 }).filter((e) => e.ts >= since) : [];
    return teamReview(events, charter.limits.tokenBudget, this.d.criteria.tally(leadId));
  }

  private onTask(leadId: string, ts: number): void {
    const lead = this.d.store.panes.get(leadId);
    const charter = this.d.charterOf(leadId);
    if (!lead || lead.kind !== 'agent' || lead.config.role !== 'master' || !charter) return;
    const prev = this.state(leadId);
    const st: ReviewState = prev ? { ...prev, tasks: prev.tasks + 1 } : { since: ts, tasks: 1, due: false };
    const dueNow = st.tasks >= charter.review.everyTasks || this.now() - st.since >= charter.review.everyDays * DAY_MS;
    if (dueNow && !st.due) {
      st.due = true;
      this.d.store.settings.set(reviewKey(leadId), st);
      const r = this.review(leadId, st.since, charter);
      const tips = r.suggestions.length > 0 ? `\nSugestões:\n${r.suggestions.map((s) => `- ${s}`).join('\n')}` : '\nNenhuma sugestão: o time está indo bem.';
      try {
        this.d.notice?.(leadId, `🔎 Revisão do time: ${reviewSummary(r)}.${tips}\nMarque como revisado no rodapé do líder. A revisão nunca muda o time sozinha.`);
      } catch {
        /* pane gone */
      }
      this.d.router.broadcast('notify', { projectId: lead.projectId, paneId: leadId, message: `"${lead.title}": hora de revisar o time (${st.tasks} tarefas desde a última revisão).` });
    } else {
      this.d.store.settings.set(reviewKey(leadId), st);
    }
    this.broadcast(lead.projectId, leadId);
  }

  private broadcast(projectId: string, teamId: string): void {
    this.d.router.broadcast('team.review', { projectId, teamId });
  }
}
