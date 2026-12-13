import { MemoryError, type ProjectMemoryService } from '../memory/projectMemory.js';
import {
  CoordinatorToolSchemas,
  isCoordinatorToolName,
  type CoordinatorToolArgs,
  type CoordinatorToolName,
} from '../../shared/mcpSchemas.js';
import type { AgentConfig, AgentEvent, AgentId, MessageFrom, Pane } from '../../shared/types.js';

import { messageFrom } from './messageFrom.js';
import { modelProblem } from '../agents/modelCatalog.js';
import type { AgentManager } from '../agents/agentManager.js';
import { deletePane } from '../panes/deletePane.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { placeTeamLead } from './layout.js';
import { dropLeadQueue, pushLeadMessage, queuedCount, requeueLeadMessages, takeLeadMessages } from './leadQueue.js';
import type { TeamLimitGuard } from './teamLimits.js';
import { dropPendingConfig, readPendingConfig, setPendingConfig, takePendingConfig, type PendingConfig } from './pendingConfig.js';
import { OrchestratorError, type Orchestrator, type OrchestratorErrorCode } from './orchestrator.js';
import type { Caller } from './permissions.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;
type HarnessKind = 'claude' | 'codex' | 'agy';

const BUSY = new Set(['starting', 'working', 'awaiting_approval']);
const SEPARATOR = '\n\n---\n\n';

function fail(code: OrchestratorErrorCode, message: string): never {
  throw new OrchestratorError(code, message);
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- per-conversation state kept in settings ------------------------------------

/** Leads the coordinator follows. `all` also covers leads created later. */
export interface Follow {
  all: boolean;
  paneIds: string[];
}
export interface Suggestion {
  label: string;
  prompt: string;
}

const followKey = (projectId: string): string => `coordinator.follow.${projectId}`;
const suggestionsKey = (projectId: string): string => `coordinator.suggestions.${projectId}`;
const EMPTY_FOLLOW: Follow = { all: false, paneIds: [] };

export function readFollow(store: Store, projectId: string): Follow {
  const f = store.settings.get<Follow>(followKey(projectId));
  if (!f || typeof f.all !== 'boolean' || !Array.isArray(f.paneIds)) return EMPTY_FOLLOW;
  return { all: f.all, paneIds: f.paneIds.filter((x): x is string => typeof x === 'string') };
}

export function writeFollow(store: Store, projectId: string, f: Follow): void {
  store.settings.set(followKey(projectId), f);
}

/** True if the project's coordinator follows `paneId` (used by the lead events, §C3). */
export function isFollowed(store: Store, projectId: string, paneId: string): boolean {
  const f = readFollow(store, projectId);
  return f.all || f.paneIds.includes(paneId);
}

export function readSuggestions(store: Store, projectId: string): Suggestion[] {
  return store.settings.get<Suggestion[]>(suggestionsKey(projectId)) ?? [];
}

export function writeSuggestions(store: Store, router: Pick<RpcRouter, 'broadcast'>, projectId: string, suggestions: Suggestion[]): void {
  store.settings.set(suggestionsKey(projectId), suggestions);
  router.broadcast('coordinator.suggestions', { projectId, suggestions });
}

// ---- tools --------------------------------------------------------------------------

export interface CoordinatorToolsDeps {
  store: Store;
  router: RpcRouter;
  agents: AgentManager;
  orchestrator: Orchestrator;
  log: Logger;
  /** Team quota holds (B3): messages to a held lead wait in its queue. */
  guard?: Pick<TeamLimitGuard, 'isHeld'>;
  /** Model catalog of a CLI; empty when it cannot be read. Defaults to `agents.models`. */
  models?: (kind: HarnessKind) => Promise<string[]>;
  /** Project memory (0.10, G5). */
  memory?: ProjectMemoryService;
}

/**
 * The `quadro` MCP tools of the project coordinator. It manages team leads; it never controls a pane of
 * another project. Inputs are validated again here: the MCP process is not trusted.
 */
export class CoordinatorTools {
  private readonly models: (kind: HarnessKind) => Promise<string[]>;

  constructor(private readonly d: CoordinatorToolsDeps) {
    this.models = d.models ?? ((k) => d.agents.models(k));
    d.agents.onEvent((paneId, e) => this.onAgentEvent(paneId, e));
  }

  async call(name: string, caller: Caller, rawArgs: unknown): Promise<unknown> {
    if (!isCoordinatorToolName(name)) fail('NOT_FOUND', `unknown tool ${name}`);
    if (caller.role !== 'coordinator') fail('FORBIDDEN', 'these tools are only available to the project coordinator');
    const parsed = CoordinatorToolSchemas[name].safeParse(rawArgs ?? {});
    if (!parsed.success) fail('BAD_REQUEST', `invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`).join('; ')}`);
    return this.run(name, this.self(caller), parsed.data as never);
  }

  /** Number of messages waiting for a lead (persisted in settings, see leadQueue.ts). */
  queued(paneId: string): number {
    const p = this.d.store.panes.get(paneId);
    return p ? queuedCount(this.d.store.settings, p.projectId, paneId) : 0;
  }

  private run<N extends CoordinatorToolName>(name: N, me: AgentPane, args: CoordinatorToolArgs<N>): Promise<unknown> | unknown {
    const a = args as never;
    switch (name) {
      case 'list_teams':
        return this.listTeams(me);
      case 'list_panes':
        return this.d.orchestrator.listPanesIn(me.projectId);
      case 'read_pane':
        return this.readPane(me, a);
      case 'create_team_lead':
        return this.createTeamLead(me, a);
      case 'send_message':
        return this.sendMessage(me, a);
      case 'configure_team_lead':
        return this.configureTeamLead(me, a);
      case 'interrupt_panes':
        return this.interruptPanes(me, a);
      case 'close_panes':
        return this.closePanes(me, a);
      case 'rename_panes':
        return this.renamePanes(me, a);
      case 'focus_panes':
        return this.focusPanes(me, a);
      case 'subscribe_pane_events':
        return this.subscribe(me, a);
      case 'unsubscribe_pane_events':
        return this.unsubscribe(me, a);
      case 'notify_user':
        return this.notifyUser(me, a);
      case 'suggest_next_actions':
        return this.suggest(me, a);
      case 'remember_fact':
        return this.memoryCall(() => this.memory().remember(me, (a as { text: string }).text));
      case 'record_decision': {
        const d = a as { decision: string; why: string };
        return this.memoryCall(() => this.memory().decide(me, d.decision, d.why));
      }
      case 'read_project_memory':
        return this.memoryCall(() => this.memory().read(me.projectId, (a as { decisions?: number }).decisions));
    }
    return undefined;
  }

  // ---- helpers ----------------------------------------------------------------

  private memory(): ProjectMemoryService {
    if (!this.d.memory) fail('BAD_REQUEST', 'project memory is not available');
    return this.d.memory;
  }

  private memoryCall<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof MemoryError) fail('BAD_REQUEST', e.message);
      throw e;
    }
  }

  private self(caller: Caller): AgentPane {
    const p = this.d.store.panes.get(caller.paneId);
    if (!p || p.kind !== 'agent' || p.config.role !== 'coordinator') fail('NOT_FOUND', 'calling pane not found');
    return p;
  }

  private pane(me: AgentPane, ref: string): Pane {
    return this.d.orchestrator.resolve(me.projectId, ref);
  }

  private agent(me: AgentPane, ref: string): AgentPane {
    const p = this.pane(me, ref);
    if (p.kind !== 'agent') fail('BAD_REQUEST', `pane ${ref} is not an agent`);
    return p;
  }

  private lead(me: AgentPane, ref: string): AgentPane {
    const p = this.agent(me, ref);
    if (p.config.role !== 'master') fail('BAD_REQUEST', `pane ${p.number} is not a team lead`);
    return p;
  }

  private busy(paneId: string): boolean {
    return this.d.agents.isRunning(paneId) && BUSY.has(this.d.agents.state(paneId).status);
  }

  /** Members of a lead's team (following owner links, so a worker's terminal counts too). */
  private team(lead: Pane): Pane[] {
    const all = this.d.store.panes.listVisible(lead.projectId);
    const inTeam = new Set([lead.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of all) {
        if (!inTeam.has(p.id) && p.ownerPaneId !== undefined && inTeam.has(p.ownerPaneId)) {
          inTeam.add(p.id);
          grew = true;
        }
      }
    }
    return all.filter((p) => p.id !== lead.id && inTeam.has(p.id));
  }

  private lastActivity(paneId: string): number | undefined {
    return this.d.store.transcript.listBefore(paneId, undefined, 1).at(-1)?.ts;
  }

  /** Checks the model against the CLI's catalog. An unreadable (empty) catalog cannot refuse anything. */
  private async checkModel(agent: AgentId, model: string | undefined): Promise<void> {
    const problem = await modelProblem(this.models, agent, model);
    if (problem !== undefined) fail('BAD_REQUEST', problem);
  }

  private async deliver(paneId: string, text: string, from: MessageFrom | undefined): Promise<void> {
    if (!this.d.agents.isRunning(paneId)) await this.d.agents.start(paneId); // resumes the stored session
    await this.d.agents.send(paneId, text, undefined, from);
  }

  // ---- busy leads: queued messages and pending config --------------------------

  private onAgentEvent(paneId: string, e: AgentEvent): void {
    if (e.type !== 'status' || e.status !== 'idle') return;
    if (this.queued(paneId) === 0 && !this.hasPendingConfig(paneId)) return;
    // Let the harness finish whatever emitted the status before starting the next turn.
    setTimeout(() => void this.flush(paneId), 0);
  }

  /** The lead's team was released (B3): deliver its queue if it is idle. */
  flushLater(paneId: string): void {
    if (this.queued(paneId) === 0 && !this.hasPendingConfig(paneId)) return;
    setTimeout(() => void this.flush(paneId), 0);
  }

  private async flush(paneId: string): Promise<void> {
    if (this.busy(paneId) || this.d.guard?.isHeld(paneId)) return;
    const owner = this.d.store.panes.get(paneId);
    const cfg = owner && takePendingConfig(this.d.store.settings, owner.projectId, paneId);
    if (cfg) {
      try {
        await this.applyConfig(paneId, cfg); // restarts the lead; its next idle flushes the queue
      } catch (e) {
        this.d.log.warn('pending lead config failed', { paneId, err: errText(e) });
      }
      return;
    }
    const pane = this.d.store.panes.get(paneId);
    if (!pane) return;
    const msgs = takeLeadMessages(this.d.store.settings, pane.projectId, paneId);
    if (msgs.length === 0) return;
    try {
      // Not findCoordinator: coordinator.ts imports this module.
      const coordinator = this.d.store.panes.listByProject(pane.projectId).find((p): p is AgentPane => p.kind === 'agent' && p.config.role === 'coordinator');
      await this.deliver(paneId, msgs.join(SEPARATOR), coordinator && messageFrom(coordinator, 'coordinator'));
    } catch (e) {
      requeueLeadMessages(this.d.store.settings, pane.projectId, paneId, msgs);
      this.d.log.warn('queued lead message not delivered', { paneId, err: errText(e) });
    }
  }

  /** CLI/model/mode changes for a busy lead, persisted in settings (see pendingConfig.ts). */
  private hasPendingConfig(paneId: string): boolean {
    const p = this.d.store.panes.get(paneId);
    return p !== undefined && readPendingConfig(this.d.store.settings, p.projectId, paneId) !== undefined;
  }

  private async applyConfig(paneId: string, cfg: PendingConfig): Promise<Pane> {
    const p = this.d.store.panes.get(paneId);
    if (!p || p.kind !== 'agent') fail('NOT_FOUND', 'team lead not found');
    const agent = cfg.agent ?? p.config.agent;
    // Same CLI without a new model keeps the current one; another CLI without a model uses its default.
    const model = cfg.model ?? (agent === p.config.agent ? p.config.model : undefined);
    return this.d.agents.switchAgent(paneId, agent, model, cfg.permissionMode);
  }

  // ---- tools ------------------------------------------------------------------

  private listTeams(me: AgentPane) {
    const all = this.d.store.panes.listVisible(me.projectId);
    const byId = new Map(all.map((p) => [p.id, p]));
    const leads = all.filter((p): p is AgentPane => p.kind === 'agent' && p.config.role === 'master');
    return {
      teams: leads.map((l) => ({
        id: l.id,
        number: l.number,
        title: l.title,
        agent: l.config.agent,
        ...(l.config.model !== undefined && { model: l.config.model }),
        permissionMode: l.config.permissionMode,
        status: this.d.agents.state(l.id).status,
        ...(this.lastActivity(l.id) !== undefined && { lastActivity: new Date(this.lastActivity(l.id) as number).toISOString() }),
        ...(this.queued(l.id) > 0 && { queuedMessages: this.queued(l.id) }),
        members: this.team(l).map((m) => this.d.orchestrator.summary(m, byId)),
      })),
    };
  }

  private readPane(me: AgentPane, a: CoordinatorToolArgs<'read_pane'>) {
    return this.d.orchestrator.readPaneIn(me.projectId, a.paneId, a.sinceCursor, true, a.maxBytes);
  }

  private async createTeamLead(me: AgentPane, a: CoordinatorToolArgs<'create_team_lead'>) {
    const agent: AgentId = a.agent === undefined ? me.config.agent : a.agent === 'agy' ? 'antigravity' : a.agent;
    this.d.orchestrator.assertNoSecret(me.id, [a.prompt]);
    await this.checkModel(agent, a.model);
    const existing = this.d.store.panes.listVisible(me.projectId).map((p) => p.rect);
    const rect = placeTeamLead(existing);
    const config: AgentConfig = {
      agent,
      role: 'master',
      permissionMode: a.permissionMode ?? me.config.permissionMode,
      ...(a.model !== undefined && { model: a.model }),
    };
    const pane = this.d.store.panes.create({ projectId: me.projectId, kind: 'agent', ...(a.title !== undefined && { title: a.title }), rect, config });
    // Announced only after the agent runs, so the UI does not start it a second time.
    try {
      await this.d.agents.start(pane.id);
    } catch (e) {
      this.d.store.panes.delete(pane.id);
      fail('BAD_REQUEST', `could not start ${agent}: ${errText(e)}`);
    }
    const created = this.d.store.panes.get(pane.id) ?? pane;
    this.d.router.broadcast('pane.created', created);
    let error: string | undefined;
    try {
      await this.d.agents.send(pane.id, a.prompt, undefined, messageFrom(me, 'coordinator'));
    } catch (e) {
      error = errText(e);
    }
    return { leadId: pane.id, number: pane.number, title: created.title, agent, rect, delivered: error === undefined, ...(error !== undefined && { error }) };
  }

  private async sendMessage(me: AgentPane, a: CoordinatorToolArgs<'send_message'>) {
    const l = this.lead(me, a.leadId);
    this.d.orchestrator.assertNoSecret(me.id, [a.message]);
    const held = this.d.guard?.isHeld(l.id) === true;
    if (held || this.busy(l.id) || this.queued(l.id) > 0) {
      const position = pushLeadMessage(this.d.store.settings, me.projectId, l.id, a.message);
      return { leadId: l.id, number: l.number, queued: true, position, ...(held && { reason: 'quota limit' }) };
    }
    try {
      await this.deliver(l.id, a.message, messageFrom(me, 'coordinator'));
    } catch (e) {
      fail('BAD_REQUEST', `message not delivered: ${errText(e)}`);
    }
    return { leadId: l.id, number: l.number, sent: true };
  }

  private async configureTeamLead(me: AgentPane, a: CoordinatorToolArgs<'configure_team_lead'>) {
    const l = this.lead(me, a.leadId);
    const agent: AgentId = a.agent === undefined ? l.config.agent : a.agent === 'agy' ? 'antigravity' : a.agent;
    await this.checkModel(agent, a.model);
    const cfg: PendingConfig = {
      ...(a.agent !== undefined && { agent }),
      ...(a.model !== undefined && { model: a.model }),
      ...(a.permissionMode !== undefined && { permissionMode: a.permissionMode }),
    };
    if (this.busy(l.id)) {
      setPendingConfig(this.d.store.settings, me.projectId, l.id, cfg);
      return { leadId: l.id, number: l.number, pending: true };
    }
    let updated: Pane;
    try {
      updated = await this.applyConfig(l.id, cfg);
    } catch (e) {
      return fail('BAD_REQUEST', `could not reconfigure the lead: ${errText(e)}`);
    }
    const c = updated.kind === 'agent' ? updated.config : l.config;
    return { leadId: l.id, number: l.number, applied: true, agent: c.agent, ...(c.model !== undefined && { model: c.model }), permissionMode: c.permissionMode };
  }

  private async interruptPanes(me: AgentPane, a: CoordinatorToolArgs<'interrupt_panes'>) {
    const results = [];
    for (const ref of a.paneIds) {
      try {
        const p = this.agent(me, ref);
        if (p.config.role === 'coordinator') fail('BAD_REQUEST', 'cannot interrupt yourself');
        if (!this.busy(p.id)) {
          results.push({ paneId: p.id, number: p.number, interrupted: false, reason: 'not working' });
          continue;
        }
        await this.d.agents.interrupt(p.id);
        results.push({ paneId: p.id, number: p.number, interrupted: true });
      } catch (e) {
        results.push({ paneId: ref, interrupted: false, reason: errText(e) });
      }
    }
    return { results };
  }

  private async closePanes(me: AgentPane, a: CoordinatorToolArgs<'close_panes'>) {
    const results = [];
    const done = new Set<string>();
    for (const ref of a.paneIds) {
      let p: Pane;
      try {
        p = this.pane(me, ref);
      } catch (e) {
        results.push({ paneId: ref, closed: false, reason: errText(e) });
        continue;
      }
      if (done.has(p.id)) continue;
      const isLead = p.kind === 'agent' && p.config.role === 'master';
      const members = a.includeTeam && isLead ? this.team(p) : [];
      const working = [p, ...members].filter((x) => x.kind === 'agent' && this.busy(x.id));
      if (working.length > 0) {
        results.push({ paneId: p.id, number: p.number, closed: false, reason: `working: pane ${working.map((x) => x.number).join(', ')}; interrupt first` });
        continue;
      }
      // Members first, so closing the lead does not turn its workers into standalone agents.
      for (const m of members.reverse()) {
        await deletePane(this.d.orchestrator.ops(), m.id);
        done.add(m.id);
      }
      await deletePane(this.d.orchestrator.ops(), p.id);
      done.add(p.id);
      dropLeadQueue(this.d.store.settings, me.projectId, p.id);
      dropPendingConfig(this.d.store.settings, me.projectId, p.id);
      results.push({ paneId: p.id, number: p.number, closed: true, ...(members.length > 0 && { teamClosed: members.length }) });
    }
    return { results };
  }

  private renamePanes(me: AgentPane, a: CoordinatorToolArgs<'rename_panes'>) {
    const results = [];
    for (const it of a.items) {
      try {
        const p = this.pane(me, it.paneId);
        const updated = this.d.store.panes.update(p.id, { title: it.title.trim() || p.title });
        if (updated) this.d.router.broadcast('pane.updated', updated);
        results.push({ paneId: p.id, number: p.number, renamed: true, title: updated?.title ?? p.title });
      } catch (e) {
        results.push({ paneId: it.paneId, renamed: false, reason: errText(e) });
      }
    }
    return { results };
  }

  private focusPanes(me: AgentPane, a: CoordinatorToolArgs<'focus_panes'>) {
    const ids = new Set<string>();
    for (const ref of a.paneIds) {
      const p = this.pane(me, ref);
      ids.add(p.id);
      if (a.includeTeam && p.kind === 'agent' && p.config.role === 'master') for (const m of this.team(p)) ids.add(m.id);
    }
    const paneIds = [...ids];
    this.d.router.broadcast('pane.focus', { projectId: me.projectId, paneIds });
    return { shown: paneIds.length };
  }

  private subscribe(me: AgentPane, a: CoordinatorToolArgs<'subscribe_pane_events'>) {
    const f = readFollow(this.d.store, me.projectId);
    const ids = new Set(f.paneIds);
    for (const ref of a.paneIds ?? []) ids.add(this.lead(me, ref).id);
    const next = { all: f.all || a.all === true, paneIds: [...ids] };
    writeFollow(this.d.store, me.projectId, next);
    return this.followView(me, next);
  }

  private unsubscribe(me: AgentPane, a: CoordinatorToolArgs<'unsubscribe_pane_events'>) {
    const f = readFollow(this.d.store, me.projectId);
    const drop = new Set((a.paneIds ?? []).map((ref) => this.pane(me, ref).id));
    const next = a.all === true ? EMPTY_FOLLOW : { all: f.all, paneIds: f.paneIds.filter((id) => !drop.has(id)) };
    writeFollow(this.d.store, me.projectId, next);
    return this.followView(me, next);
  }

  private followView(me: AgentPane, f: Follow) {
    const numbers = f.paneIds.flatMap((id) => {
      const p = this.d.store.panes.get(id);
      return p && p.projectId === me.projectId ? [p.number] : [];
    });
    return { all: f.all, following: numbers };
  }

  private notifyUser(me: AgentPane, a: CoordinatorToolArgs<'notify_user'>) {
    this.d.router.broadcast('notify', { projectId: me.projectId, paneId: me.id, message: a.message });
    return { delivered: true };
  }

  private suggest(me: AgentPane, a: CoordinatorToolArgs<'suggest_next_actions'>) {
    writeSuggestions(this.d.store, this.d.router, me.projectId, a.suggestions);
    return { shown: a.suggestions.length };
  }
}
