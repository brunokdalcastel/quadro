import { statSync } from 'node:fs';
import { allCliStatus, setCliPath } from './agents/cliStatus.js';
import type { UsageService } from './usage/usageService.js';
import { isAbsolute, resolve } from 'node:path';
import { PROTOCOL_VERSION } from '../shared/version.js';
import { APP_VERSION } from '../shared/version.js';
import { PaneConfigSchemas, type Pane } from '../shared/types.js';
import { RpcError, type RpcRouter } from './server/rpc.js';
import type { Store } from './store/index.js';
import { listShells, resolveShell } from './pty/shells.js';
import type { PtyManager } from './pty/ptyManager.js';
import { listClosedSessions } from './agents/sessionHistory.js';
import { clearConversation, ClearConversationError } from './panes/clearConversation.js';
import { deletePane } from './panes/deletePane.js';
import { gitAvailable, headSha, repoRoot } from './git/git.js';
import { createWorktree, worktreeStatus, WorktreeError } from './git/worktrees.js';
import { changesFor, ChangesError, revertFile, targetFor, type TurnSnapshots } from './git/changes.js';
import { ZodError } from 'zod';
import { DEFAULT_RULES } from '../shared/rules.js';
import { teamOf, TeamLimitError, type TeamLimitGuard } from './orchestration/teamLimits.js';
import { RetryCapError, type RetryCap } from './orchestration/retryCap.js';
import type { GuardMonitor } from './rules/guardMonitor.js';
import type { RulesService } from './rules/rulesStore.js';
import { arrangeTeams } from './orchestration/layout.js';
import { tx } from './store/db.js';
import { createTeam, duplicateTeam, DuplicateTeamError } from './panes/duplicateTeam.js';
import { createFromTemplate, deleteTemplate, listTemplates, renameTemplate, saveTemplate, setTemplateCharter, TeamTemplateError } from './panes/teamTemplates.js';
import { defaultExportName, transcriptToMarkdown } from '../shared/exportMarkdown.js';
import { TRANSCRIPT_MAX_ITEMS } from '../shared/limits.js';
import { deletePrompt, getPrompt, listPrompts, PromptLibraryError, savePrompt } from './prompts/promptLibrary.js';
import { AgentError, type AgentManager } from './agents/agentManager.js';
import type { ResumeTracker } from './agents/resume.js';
import {
  coordinatorHistory,
  CoordinatorError,
  ensureCoordinator,
  findCoordinator,
  newConversation,
  resumeConversation,
} from './orchestration/coordinator.js';
import { readSuggestions, writeSuggestions } from './orchestration/coordinatorTools.js';
import type { ExplorerPrefs, ProjectRulesResult, TeamCharterResult, TeamInfo } from '../shared/protocol.js';
import type { SearchIndexer } from './store/searchIndexer.js';
import type { SlashCommandService } from './agents/slashCommands.js';
import { CharterError, type Charters } from './orchestration/charters.js';
import { SecretError, type SecretGate } from './rules/secretGate.js';
import { secretScan } from './rules/secretScan.js';
import type { HandoffTracker } from './orchestration/handoffTracker.js';
import type { TeamDone } from './receipts/teamDone.js';
import type { TaskTokens } from './usage/taskTokens.js';
import { MemoryError, type ProjectMemoryService } from './memory/projectMemory.js';
import type { TeamReviews } from './orchestration/teamReview.js';
import { readCharter } from './orchestration/charters.js';
import { teamPillars } from './orchestration/teamPillars.js';
import { charterTexts, type TeamCharter } from '../shared/teamCharter.js';

export interface HandlerContext {
  router: RpcRouter;
  store: Store;
  pty: PtyManager;
  agents: AgentManager;
  startedAt: number;
  requestShutdown: () => void;
  /** Called after a pane was deleted (releases orchestration waits on it). */
  onPaneClosed?: (paneId: string) => void;
  /** Called after a project was closed (stops its connector servers). */
  onProjectClosed?: (projectId: string) => void;
  /** Flags terminals left over from a previous boot so attach does not auto-start them. */
  resume?: ResumeTracker;
  usage?: UsageService;
  /** Turn snapshots of non-isolated agents ("Mudanças" tab). */
  snapshots?: TurnSnapshots;
  /** Team quota limits (B3). */
  guard?: TeamLimitGuard;
  /** Correction cap per worker (0.8). */
  retries?: RetryCap;
  guardMonitor?: GuardMonitor;
  /** Project and team rules (0.8). */
  rules?: RulesService;
  /** Backfill of the search index (history from before 0.7). */
  indexer?: SearchIndexer;
  /** Slash commands reported by the agents' CLIs (composer menu). */
  slashCommands?: SlashCommandService;
  /** Team charters (0.10, G1). */
  charters?: Charters;
  /** Secrets refused in prompts (0.10, G7). */
  secrets?: SecretGate;
  handoffs?: HandoffTracker;
  teamDone?: TeamDone;
  taskTokens?: TaskTokens;
  memory?: ProjectMemoryService;
  reviews?: TeamReviews;
}

export function registerHandlers(ctx: HandlerContext): void {
  const { router, store, pty, agents } = ctx;

  /** Maps AgentError to RpcError so clients get a proper error code. */
  const agentCall = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AgentError) throw new RpcError(e.code, e.message);
      throw e;
    }
  };

  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new RpcError('NOT_FOUND', `${what} not found`);
    return v;
  };

  router.register('daemon.hello', () => ({
    version: APP_VERSION,
    protocol: PROTOCOL_VERSION,
    pid: process.pid,
    startedAt: ctx.startedAt,
  }));

  router.register('daemon.shutdown', () => {
    // Reply first; the shutdown runs on the next tick.
    setImmediate(ctx.requestShutdown);
    return {};
  });

  // ---- projects ----
  router.register('projects.list', () => store.projects.listOpen());
  router.register('projects.recent', ({ limit }) => store.projects.recent(limit));
  router.register('projects.open', ({ path }) => {
    if (!isAbsolute(path)) throw new RpcError('BAD_REQUEST', 'path must be absolute');
    const full = resolve(path);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      /* handled below */
    }
    if (!isDir) throw new RpcError('BAD_REQUEST', 'path is not an existing directory');
    const project = store.projects.open(full);
    router.broadcast('project.updated', project);
    return project;
  });
  router.register('projects.close', ({ id }) => {
    const project = need(store.projects.close(id), 'project');
    router.broadcast('project.updated', project);
    ctx.onProjectClosed?.(id);
    return {};
  });
  router.register('projects.setViewport', ({ id, viewport }) => {
    need(store.projects.get(id), 'project');
    store.projects.setViewport(id, viewport);
    return {};
  });

  // ---- panes ----
  router.register('panes.list', ({ projectId }) => store.panes.listByProject(projectId));
  router.register('panes.create', async (input) => {
    need(store.projects.get(input.projectId), 'project');
    if (input.groupId !== undefined) {
      const g = need(store.groups.get(input.groupId), 'group');
      if (g.projectId !== input.projectId) throw new RpcError('BAD_REQUEST', 'group belongs to another project');
    }
    if (input.ownerPaneId !== undefined) {
      const o = need(store.panes.get(input.ownerPaneId), 'owner pane');
      if (o.projectId !== input.projectId) throw new RpcError('BAD_REQUEST', 'owner pane belongs to another project');
    }
    const { isolate, ...rest } = input as typeof input & { isolate?: boolean };
    let pane = store.panes.create(rest);
    if (isolate && pane.kind === 'agent') {
      const project = need(store.projects.get(input.projectId), 'project');
      try {
        const worktree = await createWorktree(project.path, pane.number, pane.title);
        pane = need(store.panes.update(pane.id, { config: { ...pane.config, worktree } }), 'pane');
      } catch (e) {
        store.panes.delete(pane.id);
        throw new RpcError('BAD_REQUEST', e instanceof WorktreeError ? `não foi possível isolar: ${e.message}` : String(e));
      }
    }
    router.broadcast('pane.created', pane);
    return pane;
  });
  router.register('panes.update', ({ id, patch }) => {
    const cur = need(store.panes.get(id), 'pane');
    if (patch.groupId) {
      const g = need(store.groups.get(patch.groupId), 'group');
      if (g.projectId !== cur.projectId) throw new RpcError('BAD_REQUEST', 'group belongs to another project');
    }
    let config: Record<string, unknown> | undefined;
    if (patch.config !== undefined) {
      // The worktree is owned by the daemon: a patch can neither set nor drop it.
      const { worktree: _ignored, ...patchConfig } = patch.config;
      const keep = cur.kind === 'agent' && cur.config.worktree ? { worktree: cur.config.worktree } : {};
      const merged = PaneConfigSchemas[cur.kind].safeParse({ ...cur.config, ...patchConfig, ...keep });
      if (!merged.success) throw new RpcError('BAD_REQUEST', `invalid config for ${cur.kind} pane`);
      config = merged.data as Record<string, unknown>;
    }
    const pane = need(
      store.panes.update(id, {
        ...(patch.title !== undefined && { title: patch.title }),
        ...(patch.rect !== undefined && { rect: patch.rect }),
        ...(patch.groupId !== undefined && { groupId: patch.groupId }),
        ...(config !== undefined && { config }),
      }),
      'pane',
    );
    router.broadcast('pane.updated', pane);
    return pane;
  });
  router.register('panes.arrange', ({ projectId }) => {
    need(store.projects.get(projectId), 'project');
    const panes = store.panes.listVisible(projectId);
    const rects = arrangeTeams(
      panes.map((p) => ({
        id: p.id,
        number: p.number,
        rect: p.rect,
        ownerPaneId: p.ownerPaneId,
        lead: p.kind === 'agent' && p.config.role === 'master',
        fixed: p.kind === 'label' || p.groupId !== undefined,
      })),
    );
    const updated = tx(store.db, () => [...rects].map(([id, rect]) => store.panes.update(id, { rect })).filter((p) => p !== undefined));
    for (const p of updated) router.broadcast('pane.updated', p);
    return { moved: updated.length };
  });
  router.register('panes.delete', async ({ id, worktree }) => {
    need(store.panes.get(id), 'pane');
    const r = await deletePane({ store, router, pty, agents, ...(ctx.onPaneClosed && { onClosed: ctx.onPaneClosed }) }, id, {
      worktreePolicy: worktree ?? 'keep-if-dirty',
    });
    const wt = r?.worktree;
    if (wt && 'kept' in wt) return { kept: { path: wt.path, branch: wt.branch } };
    if (wt && 'error' in wt) return { kept: { path: wt.path, branch: wt.branch }, error: wt.error };
    return {};
  });
  router.register('agent.clear', async ({ paneId }) => {
    const closePane = (id: string) => deletePane({ store, router, pty, agents, ...(ctx.onPaneClosed && { onClosed: ctx.onPaneClosed }) }, id);
    try {
      const r = await clearConversation({ store, router, agents, closePane }, paneId);
      return { pane: r.pane, closedWorkers: r.closedWorkers, keptWorktrees: r.keptWorktrees };
    } catch (e) {
      if (e instanceof ClearConversationError) throw new RpcError(e.code, e.message);
      throw e;
    }
  });
  // ---- search and project events ----
  router.register('search.query', ({ projectId, q, limit }) => {
    need(store.projects.get(projectId), 'project');
    const st = ctx.indexer?.status();
    return {
      hits: store.search.search(projectId, q, limit),
      indexing: st?.pending ?? false,
      ...(st?.pending && { progress: { done: st.done, total: st.total } }),
    };
  });
  router.register('events.list', ({ projectId, before, limit, paneId, teamId, kinds }) => {
    need(store.projects.get(projectId), 'project');
    return store.events.list(projectId, {
      ...(before !== undefined && { before }),
      ...(limit !== undefined && { limit }),
      ...(paneId !== undefined && { paneId }),
      ...(teamId !== undefined && { teamId }),
      ...(kinds !== undefined && { kinds }),
    });
  });
  router.register('git.available', async ({ projectId }) => {
    const project = need(store.projects.get(projectId), 'project');
    if (!(await gitAvailable())) return { available: false, reason: 'git não encontrado' };
    const root = await repoRoot(project.path);
    if (!root) return { available: false, reason: 'o projeto não é um repositório git' };
    if (!(await headSha(root))) return { available: false, reason: 'o repositório ainda não tem commits' };
    return { available: true };
  });
  router.register('git.worktreeStatus', async ({ paneId }) => {
    const p = need(store.panes.get(paneId), 'pane');
    if (p.kind !== 'agent' || !p.config.worktree) return null;
    return worktreeStatus(p.config.worktree);
  });

  const changesTarget = (paneId: string) => {
    const p = need(store.panes.get(paneId), 'pane');
    if (p.kind !== 'agent') throw new RpcError('BAD_REQUEST', 'not an agent pane');
    const project = need(store.projects.get(p.projectId), 'project');
    return targetFor(project.path, p.config.worktree, ctx.snapshots?.get(paneId));
  };
  const changesCall = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ChangesError || (e instanceof Error && 'code' in e && typeof e.code === 'string' && e.code.startsWith('E'))) throw new RpcError('BAD_REQUEST', e.message);
      throw e;
    }
  };
  router.register('git.changes', ({ paneId, summary }) =>
    changesCall(async () => {
      const r = await changesFor(changesTarget(paneId));
      return summary ? { ...r, files: r.files.map((f) => ({ ...f, hunks: [] })) } : r;
    }),
  );
  router.register('git.revertFile', ({ paneId, path }) =>
    changesCall(async () => {
      await revertFile(changesTarget(paneId), path);
      return { ok: true as const };
    }),
  );

  // ---- groups ----
  router.register('groups.list', ({ projectId }) => store.groups.listByProject(projectId));
  router.register('groups.create', ({ projectId, title, rect }) => {
    need(store.projects.get(projectId), 'project');
    const group = store.groups.create(projectId, title, rect);
    router.broadcast('group.created', group);
    return group;
  });
  router.register('groups.update', ({ id, title, rect }) => {
    const group = need(
      store.groups.update(id, {
        ...(title !== undefined && { title }),
        ...(rect !== undefined && { rect }),
      }),
      'group',
    );
    router.broadcast('group.updated', group);
    return group;
  });
  router.register('groups.delete', ({ id }) => {
    const group = need(store.groups.get(id), 'group');
    const members: Pane[] = store.panes.listByGroup(id);
    store.groups.delete(id); // FK sets members' group_id to NULL
    router.broadcast('group.deleted', { id, projectId: group.projectId });
    for (const m of members) {
      const fresh = store.panes.get(m.id);
      if (fresh) router.broadcast('pane.updated', fresh);
    }
    return {};
  });

  // ---- terminals ----
  const startTerminal = (paneId: string, cols: number, rows: number) => {
    const pane = need(store.panes.get(paneId), 'pane');
    if (pane.kind !== 'terminal') throw new RpcError('BAD_REQUEST', 'pane is not a terminal');
    if (pty.isAlive(paneId)) throw new RpcError('BAD_REQUEST', 'terminal already running');
    const { shell, cwd, command } = pane.config;
    let cwdOk = false;
    try {
      cwdOk = statSync(cwd).isDirectory();
    } catch {
      /* handled below */
    }
    if (!cwdOk) throw new RpcError('BAD_REQUEST', 'cwd is not an existing directory');
    try {
      const h = pty.open({ paneId, shell: resolveShell(shell), cwd, cols, rows, ...(command !== undefined && { command }) });
      ctx.resume?.markRevived(paneId);
      return { pid: h.pid, cols: h.cols, rows: h.rows };
    } catch {
      throw new RpcError('BAD_REQUEST', 'failed to start shell');
    }
  };
  router.register('term.open', ({ paneId, cols, rows }) => startTerminal(paneId, cols, rows));
  router.register('term.restart', async ({ paneId, cols, rows }) => {
    need(store.panes.get(paneId), 'pane');
    await pty.close(paneId);
    return startTerminal(paneId, cols, rows);
  });
  router.register('term.attach', async ({ paneId }) => {
    const pane = need(store.panes.get(paneId), 'pane');
    if (ctx.resume?.isStaleTerminal(pane, pty.has(paneId))) return { snapshot: '', cols: 80, rows: 24, alive: false };
    return need(await pty.attach(paneId), 'terminal');
  });
  router.register('term.input', ({ paneId, data }) => {
    if (!pty.isAlive(paneId)) throw new RpcError('NOT_FOUND', 'terminal not running');
    pty.input(paneId, data);
    return {};
  });
  router.register('term.resize', ({ paneId, cols, rows }) => {
    if (!pty.has(paneId)) throw new RpcError('NOT_FOUND', 'terminal not found');
    pty.resize(paneId, cols, rows);
    return {};
  });
  router.register('term.close', async ({ paneId }) => {
    await pty.close(paneId);
    return {};
  });
  router.register('shells.list', () => listShells());

  // ---- agents ----
  router.register('agent.start', ({ paneId }) => agentCall(() => agents.start(paneId)));
  router.register('agent.send', ({ paneId, text, images }) =>
    agentCall(async () => {
      const guard = ctx.guard;
      if (guard?.isHeld(paneId)) {
        if ((images?.length ?? 0) > 0) throw new RpcError('BAD_REQUEST', 'o time está pausado pelo limite de cota: libere o time para enviar imagens');
        const pane = need(store.panes.get(paneId), 'pane');
        return { held: true as const, position: guard.enqueue(pane, text) };
      }
      await agents.send(paneId, text, images);
      return {};
    }),
  );
  const teamCall = <T>(fn: (g: TeamLimitGuard) => T): T => {
    if (!ctx.guard) throw new RpcError('INTERNAL', 'team limits are not available');
    try {
      return fn(ctx.guard);
    } catch (e) {
      if (e instanceof TeamLimitError) throw new RpcError('BAD_REQUEST', e.message);
      throw e;
    }
  };
  /** Quota state of the team plus the correction cap in force for its workers. */
  const teamInfo = (paneId: string): TeamInfo => {
    const info = teamCall((g) => g.info(paneId));
    const rules = ctx.rules?.forPane(paneId) ?? DEFAULT_RULES;
    const lead = teamOf(store, paneId);
    const master = lead?.config.role === 'master' ? lead : undefined;
    const pillars = master ? teamPillars(store, master, rules) : undefined;
    const done = master ? ctx.teamDone?.info(master.id, readCharter(store, master.id)) : undefined;
    const task = master ? ctx.taskTokens?.info(master.id) : undefined;
    const review = master ? ctx.reviews?.info(master.id) : undefined;
    return { ...info, retryCap: { value: rules.retryCap, source: rules.sources.retryCap }, ...(pillars && { pillars }), ...(done && { done }), ...(task && { task }), ...(review && { review }) };
  };
  router.register('team.get', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    return teamInfo(paneId);
  });
  router.register('team.setLimit', ({ paneId, limit }) => {
    need(store.panes.get(paneId), 'pane');
    teamCall((g) => g.setLimit(paneId, limit));
    return teamInfo(paneId);
  });
  router.register('team.release', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    teamCall((g) => g.release(paneId));
    return teamInfo(paneId);
  });
  // Project memory (0.10, G5): Settings → Memória do projeto.
  const memoryCall = <T>(fn: (m: ProjectMemoryService) => T): T => {
    if (!ctx.memory) throw new RpcError('INTERNAL', 'project memory is not available');
    try {
      return fn(ctx.memory);
    } catch (e) {
      if (e instanceof MemoryError) throw new RpcError('BAD_REQUEST', e.message);
      throw e;
    }
  };
  router.register('memory.get', ({ projectId }) => {
    need(store.projects.get(projectId), 'project');
    return memoryCall((m) => m.get(projectId));
  });
  router.register('memory.updateFact', ({ projectId, id, text }) => {
    need(store.projects.get(projectId), 'project');
    return memoryCall((m) => {
      m.updateFact(projectId, id, text);
      return m.get(projectId);
    });
  });
  router.register('memory.deleteFact', ({ projectId, id }) => {
    need(store.projects.get(projectId), 'project');
    return memoryCall((m) => {
      m.deleteFact(projectId, id);
      return m.get(projectId);
    });
  });
  router.register('memory.exportPreview', ({ projectId }) => {
    need(store.projects.get(projectId), 'project');
    return memoryCall((m) => m.exportPreview(projectId));
  });
  router.register('memory.exportSave', ({ projectId }) => {
    need(store.projects.get(projectId), 'project');
    return memoryCall((m) => m.exportSave(projectId));
  });
  router.register('team.markReviewed', ({ paneId, note }) => {
    need(store.panes.get(paneId), 'pane');
    const lead = teamOf(store, paneId);
    if (!lead || lead.config.role !== 'master') throw new RpcError('BAD_REQUEST', 'só times com líder têm revisão');
    ctx.reviews?.markReviewed(lead.id, note);
    return teamInfo(paneId);
  });
  // "Liberar +50%" of a budget hold (0.10, G6): the guard adds half the budget to the task and releases the team.
  router.register('team.releaseBudget', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    teamCall((g) => g.release(paneId));
    return teamInfo(paneId);
  });
  const rulesCall = <T>(fn: (r: RulesService) => T): T => {
    if (!ctx.rules) throw new RpcError('INTERNAL', 'rules are not available');
    try {
      return fn(ctx.rules);
    } catch (e) {
      if (e instanceof ZodError) throw new RpcError('BAD_REQUEST', e.issues[0]?.message ?? 'regras inválidas');
      if (e instanceof Error && (e as NodeJS.ErrnoException).code !== undefined) throw new RpcError('INTERNAL', `não foi possível gravar as regras: ${e.message}`);
      throw new RpcError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
  };
  const rulesResult = (projectId: string): ProjectRulesResult =>
    rulesCall((r) => {
      const st = r.forProject(projectId);
      const draft = r.draft(projectId);
      return { effective: st.rules, ...(st.file && { file: st.file }), storage: st.storage, git: st.git, ...(st.error !== undefined && { error: st.error }), ...(draft && { draft }) };
    });
  router.register('team.setRules', ({ paneId, rules }) => {
    need(store.panes.get(paneId), 'pane');
    const lead = teamOf(store, paneId);
    if (!lead) throw new RpcError('BAD_REQUEST', 'o painel não pertence a um time');
    rulesCall((r) => r.setTeamRules(lead.id, rules));
    return teamInfo(paneId);
  });
  router.register('secrets.release', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    return { released: ctx.secrets?.release(paneId) ?? false };
  });
  router.register('team.checkCriterion', ({ paneId, text, checked }) => {
    need(store.panes.get(paneId), 'pane');
    const lead = teamOf(store, paneId);
    if (!lead || lead.config.role !== 'master') throw new RpcError('BAD_REQUEST', 'o painel não pertence a um time');
    const charter = readCharter(store, lead.id);
    if (!charter?.done.some((c) => c.kind === 'check' && c.text === text)) throw new RpcError('BAD_REQUEST', 'esse critério não está na ficha do time');
    ctx.teamDone?.setChecked(lead.id, text, checked);
    return teamInfo(paneId);
  });
  router.register('worker.getHandoff', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    const h = ctx.handoffs?.get(paneId);
    return { status: h?.status ?? null, missing: h?.missing ?? false };
  });
  // ---- team charter (0.10, G1) ----
  const charterResult = (paneId: string): TeamCharterResult => {
    const teamId = ctx.charters?.leadOf(paneId) ?? null;
    return { teamId, charter: (teamId && ctx.charters?.get(teamId)) || null };
  };
  router.register('team.getCharter', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    return charterResult(paneId);
  });
  router.register('team.setCharter', async ({ paneId, charter }) => {
    need(store.panes.get(paneId), 'pane');
    if (!ctx.charters) throw new RpcError('INTERNAL', 'team charters are not available');
    try {
      await ctx.charters.set(paneId, charter);
    } catch (e) {
      if (e instanceof CharterError) throw new RpcError('BAD_REQUEST', e.message);
      if (e instanceof ZodError) throw new RpcError('BAD_REQUEST', e.issues[0]?.message ?? 'ficha inválida');
      if (e instanceof SecretError) throw new RpcError('BAD_REQUEST', `a ficha parece ter ${e.hit.label} (começa com "${e.hit.preview}"); tire o segredo do texto`);
      throw e;
    }
    return charterResult(paneId);
  });
  router.register('rules.get', ({ projectId }) => {
    need(store.projects.get(projectId), 'project');
    return rulesResult(projectId);
  });
  router.register('rules.save', ({ projectId, file }) => {
    need(store.projects.get(projectId), 'project');
    rulesCall((r) => r.save(projectId, file));
    return rulesResult(projectId);
  });
  router.register('rules.discardDraft', ({ projectId }) => {
    need(store.projects.get(projectId), 'project');
    rulesCall((r) => r.discardDraft(projectId));
    return rulesResult(projectId);
  });
  const retryCall = <T>(fn: (r: RetryCap) => T): T => {
    if (!ctx.retries) throw new RpcError('INTERNAL', 'correction cap is not available');
    try {
      return fn(ctx.retries);
    } catch (e) {
      if (e instanceof RetryCapError) throw new RpcError('BAD_REQUEST', e.message);
      throw e;
    }
  };
  router.register('worker.guard', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    return retryCall((r) => r.state(paneId));
  });
  router.register('worker.releaseRule', ({ paneId, rule }) => {
    need(store.panes.get(paneId), 'pane');
    if (!ctx.guardMonitor) throw new RpcError('INTERNAL', 'protected rules are not available');
    try {
      ctx.guardMonitor.release(paneId, rule);
    } catch (e) {
      throw new RpcError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
    return retryCall((r) => r.state(paneId));
  });
  router.register('worker.releaseRetry', ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    return retryCall((r) => r.release(paneId));
  });
  router.register('agent.interrupt', ({ paneId }) =>
    agentCall(async () => {
      await agents.interrupt(paneId);
      return {};
    }),
  );
  router.register('agent.stop', async ({ paneId }) => {
    need(store.panes.get(paneId), 'pane');
    await agents.stop(paneId);
    return {};
  });
  router.register('agent.approve', ({ paneId, approvalId, decision }) =>
    agentCall(() => {
      agents.approve(paneId, approvalId, decision);
      return {};
    }),
  );
  router.register('usage.get', () => ctx.usage?.list() ?? []);
  router.register('usage.refresh', async () => (ctx.usage ? await ctx.usage.refresh() : []));
  router.register('clis.status', () => allCliStatus(store));
  router.register('clis.setPath', async ({ kind, path }) => {
    try {
      setCliPath(store, kind, path);
    } catch (e) {
      throw new RpcError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
    return allCliStatus(store);
  });
  router.register('agent.switch', ({ paneId, agent, model, permissionMode }) => agentCall(() => agents.switchAgent(paneId, agent, model, permissionMode)));
  router.register('agent.setContext', ({ paneId, context }) => agentCall(() => agents.setContext(paneId, context)));
  router.register('team.duplicate', async ({ paneId }) => {
    try {
      return await duplicateTeam({ store, router, agents }, paneId);
    } catch (e) {
      if (e instanceof DuplicateTeamError) throw new RpcError(e.code, e.message);
      throw e;
    }
  });
  router.register('team.create', async ({ projectId, promptId, agent, model }) => {
    try {
      const prompt = getPrompt(store.settings, promptId);
      return await createTeam({ store, router, agents }, { projectId, title: prompt.title, briefing: prompt.body, agent, model });
    } catch (e) {
      if (e instanceof DuplicateTeamError || e instanceof PromptLibraryError) throw new RpcError(e.code, e.message);
      throw e;
    }
  });

  // ---- team templates (C4) ----
  const templateCall = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof TeamTemplateError || e instanceof DuplicateTeamError) throw new RpcError(e.code, e.message);
      throw e;
    }
  };
  const templatesChanged = (): void => router.broadcast('team.templates', listTemplates(store.settings));
  router.register('team.listTemplates', () => listTemplates(store.settings));
  router.register('team.saveTemplate', ({ leadPaneId, name }) =>
    templateCall(() => {
      const t = saveTemplate(store, leadPaneId, name);
      templatesChanged();
      return t;
    }),
  );
  router.register('team.renameTemplate', ({ id, name }) =>
    templateCall(() => {
      const t = renameTemplate(store.settings, id, name);
      templatesChanged();
      return t;
    }),
  );
  /** Refuses a charter (or first message) that carries a secret; nothing to release here, the text is the user's own form. */
  const assertNoSecretIn = (charter: TeamCharter | null, extra: string[] = []): void => {
    for (const t of [...(charter ? charterTexts(charter) : []), ...extra]) {
      const hit = secretScan(t);
      if (hit) throw new RpcError('BAD_REQUEST', `o texto parece ter ${hit.label} (começa com "${hit.preview}"); tire o segredo antes de salvar`);
    }
  };
  router.register('team.createGuided', async ({ projectId, agent, model, title, charter, prompt, saveAs }) => {
    assertNoSecretIn(charter, prompt !== undefined ? [prompt] : []);
    const briefing = prompt?.trim();
    const pane = await templateCall(() =>
      createTeam({ store, router, agents }, { projectId, title: title.trim(), agent, model, charter, ...(briefing !== undefined && briefing !== '' && { briefing }) }),
    );
    if (saveAs === undefined) return { pane };
    const template = await templateCall(() => saveTemplate(store, pane.id, saveAs));
    templatesChanged();
    return { pane, template };
  });
  router.register('team.setTemplateCharter', ({ id, charter }) =>
    templateCall(() => {
      assertNoSecretIn(charter);
      const t = setTemplateCharter(store.settings, id, charter);
      templatesChanged();
      return t;
    }),
  );
  router.register('team.deleteTemplate', ({ id }) =>
    templateCall(() => {
      deleteTemplate(store.settings, id);
      templatesChanged();
      return {};
    }),
  );
  router.register('team.createFromTemplate', ({ projectId, templateId }) =>
    templateCall(() => createFromTemplate({ store, router, agents, models: (k) => agents.models(k), ...(ctx.rules && { setTeamRules: (id, r) => ctx.rules?.setTeamRules(id, r) }) }, projectId, templateId)),
  );

  // ---- Markdown export (C3) ----
  router.register('agent.exportMarkdown', ({ paneId }) => {
    const pane = need(store.panes.get(paneId), 'pane');
    if (pane.kind !== 'agent') throw new RpcError('BAD_REQUEST', 'pane is not an agent');
    const project = need(store.projects.get(pane.projectId), 'project');
    const coordinator = pane.config.role === 'coordinator';
    const items = store.transcript.list(paneId, 0, TRANSCRIPT_MAX_ITEMS);
    const now = Date.now();
    const markdown = transcriptToMarkdown(
      { pane: coordinator ? 'Coordenador' : pane.title, number: pane.number, agent: pane.config.agent, model: pane.config.model ?? agents.sessionModel(paneId), project: project.name, exportedAt: now },
      items,
    );
    return { markdown, defaultName: defaultExportName(project.name, pane.number, new Date(now)) };
  });
  router.register('agent.commands', ({ paneId }) => ({ commands: ctx.slashCommands?.forPane(paneId) ?? [] }));
  router.register('export.lastDir', () => {
    const dir = store.settings.get<unknown>('export.lastDir');
    return { dir: typeof dir === 'string' ? dir : null };
  });
  router.register('export.setLastDir', ({ dir }) => (store.settings.set('export.lastDir', dir), {}));

  // ---- saved prompts ----
  const promptCall = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof PromptLibraryError) throw new RpcError(e.code, e.message);
      throw e;
    }
  };
  router.register('prompts.list', () => listPrompts(store.settings));
  router.register('prompts.save', (input) => promptCall(() => savePrompt(store.settings, input)));
  router.register('prompts.delete', ({ id }) => promptCall(() => (deletePrompt(store.settings, id), {})));
  router.register('agent.models', ({ kind }) => agentCall(() => agents.models(kind)));
  router.register('agent.sessions', ({ projectId }) => listClosedSessions(store.settings, projectId));

  // ---- project coordinator ----
  const coordinatorCall = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CoordinatorError) throw new RpcError(e.code, e.message);
      throw e;
    }
  };
  const coordDeps = { store, router, agents };
  router.register('coordinator.find', ({ projectId }) => ({ paneId: findCoordinator(store, projectId)?.id ?? null }));
  router.register('explorer.get', ({ projectId }) => store.settings.get<ExplorerPrefs>(`explorer.order.${projectId}`) ?? { manual: false, order: [] });
  router.register('explorer.set', ({ projectId, prefs }) => (store.settings.set(`explorer.order.${projectId}`, prefs), {}));
  router.register('coordinator.ensure', ({ projectId }) => coordinatorCall(() => ({ paneId: ensureCoordinator(coordDeps, projectId).id })));
  router.register('coordinator.newConversation', ({ projectId }) => coordinatorCall(() => newConversation(coordDeps, projectId)));
  router.register('coordinator.history', ({ projectId }) => coordinatorHistory(store, projectId));
  router.register('coordinator.suggestions', ({ projectId }) => readSuggestions(store, projectId));
  router.register('coordinator.clearSuggestions', ({ projectId }) => (writeSuggestions(store, router, projectId, []), {}));
  router.register('coordinator.resume', ({ projectId, sessionId }) => coordinatorCall(() => resumeConversation(coordDeps, projectId, sessionId)));
  router.register('agent.transcript', ({ paneId, beforeSeq, limit }) =>
    agentCall(() => agents.transcript(paneId, beforeSeq, limit)),
  );

  // ---- notes ----
  router.register('notes.get', ({ paneId }) => {
    const pane = need(store.panes.get(paneId), 'pane');
    if (pane.kind !== 'note') throw new RpcError('BAD_REQUEST', 'pane is not a note');
    return store.notes.get(paneId);
  });
  router.register('notes.save', ({ paneId, body }) => {
    const pane = need(store.panes.get(paneId), 'pane');
    if (pane.kind !== 'note') throw new RpcError('BAD_REQUEST', 'pane is not a note');
    return store.notes.save(paneId, body);
  });
}
