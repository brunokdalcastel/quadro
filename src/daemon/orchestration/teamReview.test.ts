import { describe, expect, it } from 'vitest';
import type { Pane, ProjectEvent, ProjectEventKind } from '../../shared/types.js';
import { TeamCharterSchema } from '../../shared/teamCharter.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { reviewSummary, teamReview, TeamReviews } from './teamReview.js';

let id = 0;
const ev = (kind: ProjectEventKind, data: Record<string, unknown> = {}, paneNumber?: number): ProjectEvent => ({ id: ++id, projectId: 'p', ts: 1, kind, data, ...(paneNumber !== undefined && { paneNumber }) });

describe('teamReview', () => {
  it('suggests by fixed rules from the team timeline', () => {
    const events = [
      ev('task.tokens', { tokens: 80_000 }),
      ev('task.tokens', { tokens: 90_000 }),
      ev('retry.capped', {}, 3),
      ev('retry.capped', {}, 3),
      ev('retry.capped', {}, 4),
      ev('handoff', { missing: true }),
      ev('handoff', { status: 'done' }),
      ev('alarm', { alarm: 'worker.silent' }),
      ev('alarm', { alarm: 'worker.silent' }),
      ev('rule.blocked', {}),
    ];
    const r = teamReview(events, 100_000);
    expect(r).toMatchObject({ tasks: 2, tokensAvg: 85_000, tokensMax: 90_000, capped: [{ paneNumber: 3, count: 2 }, { paneNumber: 4, count: 1 }], ruleBlocked: 1, alarms: 2, handoffs: { total: 2, missing: 1, blocked: 0 } });
    expect(r.suggestions).toEqual([
      'O worker 3 bateu o teto de correções 2 vezes: dividir a tarefa ou trocar o modelo dele.',
      '1 de 2 handoffs faltaram: reforçar a saída de cada papel na ficha.',
      'Nenhum critério de comando foi conferido: adicionar um critério de comando na ficha (por exemplo, npm test).',
      'A tarefa média usou 85 mil de 100 mil tokens: rever o orçamento ou usar workers enxutos.',
      '2 alarmes de ausência: dividir tarefas longas.',
    ]);
    expect(reviewSummary(r)).toContain('2 tarefas · média de 85 mil tokens (máx. 90 mil)');
  });
  it('a healthy team gets no suggestion', () => {
    const r = teamReview([ev('task.tokens', { tokens: 1000 }), ev('handoff', { status: 'done' })], 100_000, { proved: 3, failed: 0, notRun: 0 });
    expect(r.suggestions).toEqual([]);
  });
});

describe('TeamReviews', () => {
  it('comes due after review.everyTasks tasks; marking it reviewed resets the count and records the note', () => {
    const store = createStore(openDb(':memory:'));
    const projectId = store.projects.open('C:\\proj').id;
    const lead = store.panes.create({ projectId, kind: 'agent', title: 'Líder', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'master', permissionMode: 'auto' } }) as Extract<Pane, { kind: 'agent' }>;
    const charter = TeamCharterSchema.parse({ version: 1, goal: 'x', review: { everyTasks: 2, everyDays: 14 } });
    const notices: string[] = [];
    const decided: string[] = [];
    let reset = 0;
    const reviews = new TeamReviews({
      store,
      router: { broadcast: () => undefined } as never,
      charterOf: () => charter,
      criteria: { tally: () => ({ proved: 1, failed: 0, notRun: 0 }), resetTally: () => void reset++ },
      notice: (_id, t) => notices.push(t),
      decide: (_id, t) => decided.push(t),
      now: () => 5000,
    });
    tryRecordEvent(store, undefined, lead, 'task.tokens', { tokens: 100 }, 1000);
    expect(reviews.info(lead.id)).toEqual({ due: false, tasks: 1, since: 1000 });
    tryRecordEvent(store, undefined, lead, 'task.tokens', { tokens: 300 }, 2000);
    expect(reviews.info(lead.id)).toMatchObject({ due: true, tasks: 2, suggestions: [] });
    expect(notices[0]).toContain('Revisão do time: 2 tarefas');
    tryRecordEvent(store, undefined, lead, 'task.tokens', { tokens: 300 }, 3000);
    expect(notices).toHaveLength(1);
    reviews.markReviewed(lead.id, 'manter o time como está');
    expect(decided).toEqual(['manter o time como está']);
    expect(reset).toBe(1);
    expect(reviews.info(lead.id)).toEqual({ due: false, tasks: 0, since: 5000 });
    expect(store.events.list(projectId, { kinds: ['team.reviewed'] })[0]?.data).toEqual({ tasks: 3, note: 'manter o time como está' });
    reviews.dispose();
  });
});
