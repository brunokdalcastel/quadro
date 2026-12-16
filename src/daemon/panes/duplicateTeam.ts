import { isReadOnlyRole, type ContextProfile, type Pane, type Rect, type WorkerRole } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import { AGENT_SIZE, placeNear } from '../orchestration/layout.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { charterKey } from '../orchestration/charters.js';
import type { TeamCharter } from '../../shared/teamCharter.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

export class DuplicateTeamError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'BAD_REQUEST',
    message: string,
  ) {
    super(message);
  }
}

export interface DuplicateTeamDeps {
  store: Store;
  router: RpcRouter;
  agents: AgentManager;
}

/** Appended to the replayed briefing so the new team lead uses its own copies, not the original team. */
export function teamNote(own: { number: number; title: string }[]): string {
  const list = own.map((w) => `painel ${w.number} — ${w.title}`).join('; ');
  return (
    `(Quadro) Este é um time duplicado. Os seus agentes já estão abertos e em espera: ${list}. ` +
    'Use somente esses painéis (passe o número deles como workerId). Os outros agentes do canvas pertencem a outro líder de time e você não pode comandá-los. ' +
    'Não abra agentes novos para esses papéis e não repita tarefas antigas: aguarde a primeira tarefa do usuário.'
  );
}

/** Rect for a new team lead: right of everything in the project, aligned with the original team lead. */
export function rectForNewLead(original: Rect, all: Rect[]): Rect {
  const maxRight = Math.max(original.x + original.w, ...all.map((r) => r.x + r.w));
  return { x: maxRight + 120, y: original.y, w: original.w, h: original.h };
}

/** Where a brand-new team lead goes: right of everything, or the top-left of an empty canvas. */
export function rectForFirstLead(all: Rect[]): Rect {
  const size = { w: AGENT_SIZE.w, h: 620 };
  if (all.length === 0) return { x: 80, y: 80, ...size };
  const top = Math.min(...all.map((r) => r.y));
  return rectForNewLead({ x: 0, y: top, ...size }, all);
}

/** Creates a team lead in `projectId`, starts it and sends `briefing` (when given) as its first message. */
export async function createTeam(
  deps: DuplicateTeamDeps,
  input: {
    projectId: string;
    title: string;
    briefing?: string | undefined;
    agent: AgentPane['config']['agent'];
    model?: string | undefined;
    permissionMode?: string | undefined;
    context?: ContextProfile | undefined;
    /** Team charter (0.10): set before the first message, so the lead receives it with that message. */
    charter?: TeamCharter | undefined;
  },
): Promise<AgentPane> {
  const lead = await startLead(deps, input);
  if (input.charter !== undefined) deps.store.settings.set(charterKey(lead.id), input.charter);
  if (input.briefing !== undefined) await deps.agents.send(lead.id, input.briefing).catch(() => undefined);
  return deps.store.panes.get(lead.id) as AgentPane;
}

/** Creates and starts a team lead right of everything in the project; nothing is sent to it. */
async function startLead(
  deps: DuplicateTeamDeps,
  input: { projectId: string; title: string; agent: AgentPane['config']['agent']; model?: string | undefined; permissionMode?: string | undefined; context?: ContextProfile | undefined; rect?: Rect },
): Promise<AgentPane> {
  if (!deps.store.projects.get(input.projectId)) throw new DuplicateTeamError('NOT_FOUND', 'project not found');
  const all = deps.store.panes.listVisible(input.projectId);
  const lead = deps.store.panes.create({
    projectId: input.projectId,
    kind: 'agent',
    title: input.title,
    rect: input.rect ?? rectForFirstLead(all.map((p) => p.rect)),
    config: { agent: input.agent, role: 'master', permissionMode: input.permissionMode ?? 'auto', ...(input.model !== undefined && { model: input.model }), ...(input.context !== undefined && { context: input.context }) },
  });
  try {
    await deps.agents.start(lead.id);
  } catch (e) {
    deps.store.panes.delete(lead.id);
    throw new DuplicateTeamError('BAD_REQUEST', `could not start ${input.agent}: ${e instanceof Error ? e.message : String(e)}`);
  }
  deps.router.broadcast('pane.created', deps.store.panes.get(lead.id) ?? lead);
  return deps.store.panes.get(lead.id) as AgentPane;
}

/** What is needed to open one worker again. */
export interface WorkerSpec {
  agent: AgentPane['config']['agent'];
  model?: string | undefined;
  permissionMode?: string | undefined;
  title: string;
  briefing?: string | undefined;
  workerRole?: WorkerRole | undefined;
  context?: ContextProfile | undefined;
  roleId?: string | undefined;
  connectors?: string[] | undefined;
}

/**
 * Opens each worker next to `lead` (owned by it), starts it and replays its briefing.
 * A worker whose CLI does not start is skipped: the team lead can spawn a replacement itself.
 */
export async function spawnWorkers(deps: DuplicateTeamDeps, lead: AgentPane, workers: WorkerSpec[]): Promise<{ number: number; title: string; roleDowngraded?: true }[]> {
  const own: { number: number; title: string; roleDowngraded?: true }[] = [];
  for (const w of workers) {
    const rects = deps.store.panes.listVisible(lead.projectId).map((p) => p.rect);
    // Antigravity cannot run read-only workers: such a worker comes back as an implementer.
    const roleDowngraded = isReadOnlyRole(w.workerRole) && w.agent === 'antigravity';
    const workerRole = roleDowngraded ? undefined : w.workerRole;
    const pane = deps.store.panes.create({
      projectId: lead.projectId,
      kind: 'agent',
      title: w.title,
      rect: placeNear(lead.rect, AGENT_SIZE, rects),
      ownerPaneId: lead.id,
      config: {
        agent: w.agent,
        role: 'worker',
        ...(workerRole !== undefined && workerRole !== 'implementer' && { workerRole }),
        permissionMode: w.permissionMode ?? lead.config.permissionMode,
        ...(w.model !== undefined && { model: w.model }),
        ...(w.briefing !== undefined && { briefing: w.briefing }),
        ...(w.context !== undefined && { context: w.context }),
        ...(w.roleId !== undefined && { roleId: w.roleId }),
        ...(w.connectors !== undefined && { connectors: w.connectors }),
      },
    });
    try {
      await deps.agents.start(pane.id);
    } catch {
      deps.store.panes.delete(pane.id);
      continue;
    }
    deps.router.broadcast('pane.created', deps.store.panes.get(pane.id) ?? pane);
    own.push({ number: pane.number, title: pane.title, ...(roleDowngraded && { roleDowngraded: true as const }) });
    if (w.briefing !== undefined) await deps.agents.send(pane.id, w.briefing).catch(() => undefined);
  }
  return own;
}

/** Start of the notes the Quadro appends to a replayed briefing (dropped when the briefing is read back). */
export const QUADRO_NOTE_MARK = '\n\n(Quadro) ';

/** The team lead's first user message (its briefing) without notes the Quadro appended, if it has one. */
export function leadBriefing(store: Store, leadId: string): string | undefined {
  const first = store.transcript.list(leadId, 0, 20).find((i) => i.kind === 'user');
  let text = first?.text ?? '';
  const cut = text.indexOf(QUADRO_NOTE_MARK);
  if (cut >= 0) text = text.slice(0, cut);
  text = text.trim();
  return text ? text : undefined;
}

/** Workers a team lead owns, in canvas order. */
export function teamWorkers(store: Store, lead: AgentPane): AgentPane[] {
  return store.panes
    .listVisible(lead.projectId)
    .filter((p): p is AgentPane => p.kind === 'agent' && p.ownerPaneId === lead.id && p.config.role === 'worker');
}

/**
 * Creates a second team lead in the same project with the same CLI, model, mode and briefing as `leadId`,
 * plus a fresh copy of each of its workers (same CLI, model, title and first instructions).
 */
export async function duplicateTeam(deps: DuplicateTeamDeps, leadId: string): Promise<AgentPane> {
  const lead = deps.store.panes.get(leadId);
  if (!lead || lead.kind !== 'agent') throw new DuplicateTeamError('NOT_FOUND', 'team lead not found');
  if (lead.config.role !== 'master') throw new DuplicateTeamError('BAD_REQUEST', 'pane is not a team lead');

  const all = deps.store.panes.listVisible(lead.projectId);
  const workers = teamWorkers(deps.store, lead);
  const briefing = leadBriefing(deps.store, lead.id);

  const { agent, model, permissionMode, context } = lead.config;
  const copy = await startLead(deps, {
    projectId: lead.projectId,
    title: `${lead.title} (cópia)`,
    agent,
    model,
    permissionMode,
    context,
    rect: rectForNewLead(lead.rect, all.map((p) => p.rect)),
  });
  const charter = deps.store.settings.get<unknown>(charterKey(lead.id));
  if (charter !== undefined && charter !== null) deps.store.settings.set(charterKey(copy.id), charter);
  const own = await spawnWorkers(
    deps,
    copy,
    workers.map((w) => ({ agent: w.config.agent, model: w.config.model, permissionMode: w.config.permissionMode, title: w.title, briefing: w.config.briefing, workerRole: w.config.workerRole, context: w.config.context, roleId: w.config.roleId, connectors: w.config.connectors })),
  );

  if (briefing !== undefined) {
    const note = own.length > 0 ? `\n\n${teamNote(own)}` : '';
    await deps.agents.send(copy.id, `${briefing}${note}`).catch(() => undefined);
  }
  return deps.store.panes.get(copy.id) as AgentPane;
}
