import { randomUUID } from 'node:crypto';
import { TEAM_TEMPLATES_MAX, TeamTemplateSchema, TemplateNameSchema, type TeamTemplate } from '../../shared/teamTemplates.js';
import { TeamRulesSchema, type TeamRules } from '../../shared/rules.js';
import type { Pane } from '../../shared/types.js';
import { modelProblem, type ModelLister } from '../agents/modelCatalog.js';
import { teamRulesKey } from '../rules/rulesStore.js';
import { readCharter } from '../orchestration/charters.js';
import type { TeamCharter } from '../../shared/teamCharter.js';
import type { SettingsRepo } from '../store/repos/settingsRepo.js';
import type { Store } from '../store/index.js';
import { createTeam, leadBriefing, spawnWorkers, teamWorkers, type DuplicateTeamDeps } from './duplicateTeam.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

const KEY = 'team.templates';

export class TeamTemplateError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'BAD_REQUEST',
    message: string,
  ) {
    super(message);
  }
}

/** Appended to the lead's briefing so it uses the workers the template opened instead of spawning new ones. */
export function templateNote(own: { number: number; title: string }[]): string {
  const list = own.map((w) => `pane ${w.number} — ${w.title}`).join('; ');
  return (
    `(Quadro) This team was created from a saved template. Your workers are already open and idle: ${list}. ` +
    'Use these panes (pass their number as workerId) instead of spawning new agents for the same roles, and wait for the first task from the user.'
  );
}

/** Saved templates, oldest first. Invalid stored entries are dropped, never fatal. */
export function listTemplates(settings: SettingsRepo): TeamTemplate[] {
  const raw = settings.get<unknown[]>(KEY);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const p = TeamTemplateSchema.safeParse(r);
    return p.success ? [p.data] : [];
  });
}

function getTemplate(settings: SettingsRepo, id: string): TeamTemplate {
  const t = listTemplates(settings).find((x) => x.id === id);
  if (!t) throw new TeamTemplateError('NOT_FOUND', 'modelo de time não encontrado');
  return t;
}

function cleanName(list: TeamTemplate[], name: string, exceptId?: string): string {
  const parsed = TemplateNameSchema.safeParse(name);
  if (!parsed.success) throw new TeamTemplateError('BAD_REQUEST', 'o nome do modelo precisa ter de 1 a 100 caracteres');
  const n = parsed.data;
  if (list.some((t) => t.id !== exceptId && t.name.toLowerCase() === n.toLowerCase())) {
    throw new TeamTemplateError('BAD_REQUEST', `já existe um modelo chamado "${n}"`);
  }
  return n;
}

/** The template of a team as it is now: lead and workers with CLI, model, mode, title and briefing. */
export function templateFromTeam(store: Store, leadPaneId: string, name: string, now = Date.now()): Omit<TeamTemplate, 'id'> {
  const lead = store.panes.get(leadPaneId);
  if (!lead || lead.kind !== 'agent') throw new TeamTemplateError('NOT_FOUND', 'líder de time não encontrado');
  if (lead.config.role !== 'master') throw new TeamTemplateError('BAD_REQUEST', 'o painel não é um líder de time');
  const briefing = leadBriefing(store, lead.id);
  const { agent, model, permissionMode, context } = lead.config;
  const rules = TeamRulesSchema.safeParse(store.settings.get<unknown>(teamRulesKey(lead.id)));
  const charter = readCharter(store, lead.id);
  return {
    name,
    createdAt: now,
    ...(charter && { charter }),
    ...(rules.success && Object.keys(rules.data).length > 0 && { rules: rules.data }),
    lead: { agent, permissionMode, title: lead.title, ...(model !== undefined && { model }), ...(briefing !== undefined && { briefing }), ...(context !== undefined && { context }) },
    workers: teamWorkers(store, lead).map((w) => ({
      agent: w.config.agent,
      permissionMode: w.config.permissionMode,
      title: w.title,
      ...(w.config.model !== undefined && { model: w.config.model }),
      ...(w.config.briefing !== undefined && { briefing: w.config.briefing }),
      ...(w.config.workerRole !== undefined && { workerRole: w.config.workerRole }),
      ...(w.config.context !== undefined && { context: w.config.context }),
      ...(w.config.roleId !== undefined && { roleId: w.config.roleId }),
      ...(w.config.connectors !== undefined && { connectors: w.config.connectors }),
    })),
  };
}

/** Saves the team of `leadPaneId` as a new template. */
export function saveTemplate(store: Store, leadPaneId: string, name: string, now = Date.now()): TeamTemplate {
  const list = listTemplates(store.settings);
  const n = cleanName(list, name);
  if (list.length >= TEAM_TEMPLATES_MAX) {
    throw new TeamTemplateError('BAD_REQUEST', `limite de ${TEAM_TEMPLATES_MAX} modelos de time: apague um para salvar outro`);
  }
  const parsed = TeamTemplateSchema.safeParse({ id: `tpl_${randomUUID()}`, ...templateFromTeam(store, leadPaneId, n, now) });
  if (!parsed.success) throw new TeamTemplateError('BAD_REQUEST', `o time não cabe num modelo: ${parsed.error.issues[0]?.message ?? 'inválido'}`);
  store.settings.set(KEY, [...list, parsed.data]);
  return parsed.data;
}

export function renameTemplate(settings: SettingsRepo, id: string, name: string): TeamTemplate {
  const list = listTemplates(settings);
  const i = list.findIndex((t) => t.id === id);
  const cur = list[i];
  if (!cur) throw new TeamTemplateError('NOT_FOUND', 'modelo de time não encontrado');
  const next = { ...cur, name: cleanName(list, name, id) };
  list[i] = next;
  settings.set(KEY, list);
  return next;
}

/** Sets (or removes) the charter of a saved template ("Editar ficha", 0.10). */
export function setTemplateCharter(settings: SettingsRepo, id: string, charter: TeamCharter | null): TeamTemplate {
  const list = listTemplates(settings);
  const i = list.findIndex((t) => t.id === id);
  const cur = list[i];
  if (!cur) throw new TeamTemplateError('NOT_FOUND', 'modelo de time não encontrado');
  const { charter: _old, ...rest } = cur;
  const next: TeamTemplate = charter ? { ...rest, charter } : rest;
  list[i] = next;
  settings.set(KEY, list);
  return next;
}

export function deleteTemplate(settings: SettingsRepo, id: string): void {
  const list = listTemplates(settings);
  const next = list.filter((t) => t.id !== id);
  if (next.length === list.length) throw new TeamTemplateError('NOT_FOUND', 'modelo de time não encontrado');
  settings.set(KEY, next);
}

/** Model to use for a template entry: the saved one if the CLI still offers it, else the CLI default (with a warning). */
async function usableModel(models: ModelLister, who: string, agent: AgentPane['config']['agent'], model: string | undefined, warnings: string[]): Promise<string | undefined> {
  const problem = await modelProblem(models, agent, model);
  if (problem === undefined) return model;
  warnings.push(`${who}: o modelo "${model ?? ''}" não existe mais no ${agent}; usando o modelo padrão`);
  return undefined;
}

/**
 * Opens the template's team in `projectId`: the lead right of everything, its workers next to it, each
 * briefing replayed. No transcript is copied.
 */
export async function createFromTemplate(
  deps: DuplicateTeamDeps & { models: ModelLister; setTeamRules?: (leadId: string, rules: TeamRules | null) => void },
  projectId: string,
  templateId: string,
): Promise<{ pane: AgentPane; warnings: string[] }> {
  const t = getTemplate(deps.store.settings, templateId);
  const warnings: string[] = [];
  const leadModel = await usableModel(deps.models, t.lead.title, t.lead.agent, t.lead.model, warnings);
  const workers = [];
  for (const w of t.workers) workers.push({ ...w, model: await usableModel(deps.models, w.title, w.agent, w.model, warnings) });

  const lead = await createTeam(deps, {
    projectId,
    title: t.lead.title,
    agent: t.lead.agent,
    model: leadModel,
    permissionMode: t.lead.permissionMode,
    context: t.lead.context,
    charter: t.charter,
  });
  if (t.rules) deps.setTeamRules?.(lead.id, t.rules);
  const own = await spawnWorkers(deps, lead, workers);
  for (const o of own) if (o.roleDowngraded) warnings.push(`${o.title}: o antigravity não roda worker só de leitura; abrindo como implementador`);
  if (own.length < workers.length) warnings.push(`${workers.length - own.length} worker(s) não puderam ser abertos`);
  if (t.lead.briefing !== undefined) {
    const note = own.length > 0 ? `\n\n${templateNote(own)}` : '';
    await deps.agents.send(lead.id, `${t.lead.briefing}${note}`).catch(() => undefined);
  }
  return { pane: deps.store.panes.get(lead.id) as AgentPane, warnings };
}
