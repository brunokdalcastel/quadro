import { TeamCharterSchema, emptyCharter, type Criterion, type IsolatePolicy, type MemoryPolicy, type RoleSpec, type TeamCharter, type Topology } from '../../shared/teamCharter.js';
import { suggestTopology, type TopologyAnswers, type WizardStep } from '../../shared/pillars.js';
import type { AgentId } from '../../shared/types.js';

/** State of the guided team wizard (0.10, G2). Pure: the component only renders it and calls these functions. */

export const WIZARD_STEPS: { step: WizardStep; title: string; pillars: string }[] = [
  { step: 1, title: 'Meta e pronto', pillars: 'P1, P6' },
  { step: 2, title: 'Não fazer e entrega', pillars: 'P1' },
  { step: 3, title: 'Topologia e papéis', pillars: 'P2, P3' },
  { step: 4, title: 'Memória e limites', pillars: 'P4, P5, P7' },
  { step: 5, title: 'Revisão e salvar', pillars: 'P8' },
];

/** Fixed suggestions for "don't" (tests and CI are already locked by the 0.8 rules). */
export const DONT_SUGGESTIONS = [
  'Não editar testes nem CI para fazer passar',
  'Não fazer merge nem push na main',
  'Não instalar dependência sem pedir',
  'Não apagar arquivos fora da tarefa',
];

export interface WizardDraft {
  goal: string;
  done: Criterion[];
  dont: string[];
  deliverable: string;
  topology: Topology;
  roles: RoleSpec[];
  answers: TopologyAnswers;
  reason: string;
  memory: MemoryPolicy;
  maxParallel: number;
  /** Empty = no budget. */
  tokenBudget: string;
  isolate: IsolatePolicy;
  everyTasks: number;
  everyDays: number;
}

export interface WizardState {
  step: WizardStep;
  draft: WizardDraft;
}

export function draftFromCharter(c: TeamCharter): WizardDraft {
  return {
    goal: c.goal,
    done: c.done.map((d) => ({ ...d })),
    dont: [...c.dont],
    deliverable: c.deliverable,
    topology: c.topology,
    roles: c.roles.map((r) => ({ ...r })),
    answers: { changesCode: true, independentParts: c.topology === 'parallel', secondOpinion: c.topology === 'review' || c.roles.some((r) => r.workerRole === 'reviewer') },
    reason: '',
    memory: c.memory,
    maxParallel: c.limits.maxParallel,
    tokenBudget: c.limits.tokenBudget !== undefined ? String(c.limits.tokenBudget) : '',
    isolate: c.limits.isolate,
    everyTasks: c.review.everyTasks,
    everyDays: c.review.everyDays,
  };
}

/** Command criteria suggested from the project's test commands. */
export function suggestedCriteria(testCommands: string[]): Criterion[] {
  return testCommands.slice(0, 5).map((command) => ({ kind: 'command', command, expect: 'exit0' }));
}

export function initialWizard(opts: { charter?: TeamCharter | undefined; testCommands?: string[]; step?: WizardStep; lead?: AgentId } = {}): WizardState {
  if (opts.charter) return { step: opts.step ?? 1, draft: draftFromCharter(opts.charter) };
  const draft = draftFromCharter(emptyCharter());
  draft.done = suggestedCriteria(opts.testCommands ?? []);
  draft.dont = DONT_SUGGESTIONS.slice(0, 3);
  draft.answers = { changesCode: true, independentParts: false, secondOpinion: false };
  return { step: opts.step ?? 1, draft: applyAnswers(draft, draft.answers, opts.lead) };
}

/** Applies the three yes/no answers: topology, roles and the reason come from `suggestTopology`. */
export function applyAnswers(d: WizardDraft, answers: TopologyAnswers, lead: AgentId = 'claude'): WizardDraft {
  const s = suggestTopology(answers, lead);
  return { ...d, answers, topology: s.topology, roles: s.roles, reason: s.reason };
}

export function toggleDont(d: WizardDraft, line: string): WizardDraft {
  return { ...d, dont: d.dont.includes(line) ? d.dont.filter((l) => l !== line) : [...d.dont, line] };
}

export function addCriterion(d: WizardDraft, c: Criterion): WizardDraft {
  const text = c.kind === 'command' ? c.command.trim() : c.text.trim();
  if (text === '') return d;
  const dup = d.done.some((x) => (x.kind === 'command' ? x.command : x.text) === text && x.kind === c.kind);
  if (dup) return d;
  return { ...d, done: [...d.done, c.kind === 'command' ? { kind: 'command', command: text, expect: 'exit0' } : { kind: 'check', text }] };
}

export function removeAt<T>(list: T[], i: number): T[] {
  return list.filter((_, j) => j !== i);
}

/** Patches one role; a key set to `undefined` is removed (e.g. "CLI the lead picks"). */
export function updateRole(d: WizardDraft, i: number, patch: { [K in keyof RoleSpec]?: RoleSpec[K] | undefined }): WizardDraft {
  return {
    ...d,
    roles: d.roles.map((r, j) => {
      if (j !== i) return r;
      const next: Record<string, unknown> = { ...r, ...patch };
      for (const k of Object.keys(patch)) if (next[k] === undefined) delete next[k];
      return next as RoleSpec;
    }),
  };
}

/** Builds the charter, or the first validation error in Portuguese. */
export function buildCharter(d: WizardDraft): { charter: TeamCharter } | { error: string; step: WizardStep } {
  const budget = d.tokenBudget.trim().replace(/[.\s_]/g, '');
  if (budget !== '' && !/^\d+$/.test(budget)) return { error: 'O orçamento de tokens precisa ser um número.', step: 4 };
  const parsed = TeamCharterSchema.safeParse({
    version: 1,
    goal: d.goal,
    done: d.done,
    dont: d.dont,
    deliverable: d.deliverable,
    topology: d.topology,
    roles: d.roles.map((r) => {
      const { agent, model, ...rest } = r;
      return { ...rest, ...(agent !== undefined && { agent }), ...(model !== undefined && model.trim() !== '' && { model: model.trim() }) };
    }),
    memory: d.memory,
    limits: { maxParallel: d.maxParallel, isolate: d.isolate, ...(budget !== '' && { tokenBudget: Number(budget) }) },
    review: { everyTasks: d.everyTasks, everyDays: d.everyDays },
  });
  if (parsed.success) return { charter: parsed.data };
  const issue = parsed.error.issues[0];
  const field = String(issue?.path[0] ?? '');
  const step: WizardStep = field === 'goal' || field === 'done' ? 1 : field === 'dont' || field === 'deliverable' ? 2 : field === 'roles' || field === 'topology' ? 3 : field === 'review' ? 5 : 4;
  return { error: issue?.message ?? 'Ficha inválida.', step };
}

/** Error that blocks leaving `step`, if any. The goal is the only mandatory field. */
export function stepError(d: WizardDraft, step: WizardStep): string | undefined {
  if (step === 1 && d.goal.trim() === '') return 'Escreva a meta do time.';
  return undefined;
}
