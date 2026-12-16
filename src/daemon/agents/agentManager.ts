import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { READ_CAP_BYTES } from '../../shared/limits.js';
import type { ImageAttachment } from '../../shared/images.js';
import { effectiveContext, isReadOnlyRole, type AgentEvent, type ContextProfile, type AgentId, type AgentStatus, type ApprovalAction, type Decision, type MessageFrom, type Pane, type Worktree } from '../../shared/types.js';
import type { PaneTokens } from '../control/paneTokens.js';
import { ClaudeHarness } from '../harnesses/claude/claudeHarness.js';
import { AgyHarness } from '../harnesses/agy/agyHarness.js';
import { CodexHarness } from '../harnesses/codex/codexHarness.js';
import { harnessKindOf, normalizePermissionMode, type Harness } from '../harnesses/types.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { coordinatorPrompt } from '../orchestration/coordinatorPrompt.js';
import { masterPrompt } from '../orchestration/masterPrompt.js';
import { Approvals, type PendingApproval } from './approvals.js';
import { criteriaLine } from '../../shared/criteria.js';

/** An isolated worker runs in its worktree, at the same subfolder the project has in the repository. */
export function agentCwd(projectPath: string, worktree: Worktree | undefined): string {
  return worktree ? join(worktree.path, worktree.subdir) : projectPath;
}

export type HarnessFactory = (kind: ReturnType<typeof harnessKindOf>) => Harness;

export interface AgentManagerDeps {
  store: Store;
  router: RpcRouter;
  log: Logger;
  tokens: PaneTokens;
  /** Base URL of the daemon HTTP server, e.g. http://127.0.0.1:1234 (known only after listen). */
  getUrl: () => string;
  /** Absolute path of the bundled MCP server (out/mcp/index.mjs). */
  mcpEntry: string;
  harnessFactory?: HarnessFactory;
  /** Runs before a message reaches the agent (turn snapshot for the "Mudanças" tab). Errors are logged, never thrown. */
  beforeSend?: (paneId: string) => Promise<void>;
  /** Protected-path groups that apply to a pane (rules in effect, before the released ones are removed). */
  protectedFor?: (paneId: string) => { name: string; paths: string[] }[];
  /** Text the CLI receives for a message (the lead's team charter in front, 0.10). The transcript keeps the original. */
  decorateSend?: (paneId: string, text: string) => string;
}

interface Running {
  /** Prefix that keeps item ids unique across restarts: harnesses count ids from 1 in every process. */
  runId: string;
  harness: Harness;
  status: AgentStatus;
  lastText: string;
}

export interface AgentState {
  status: AgentStatus;
  lastText: string;
  pendingApprovals: PendingApproval[];
  context?: { used: number; size?: number };
}

export type PermissionResult =
  | { behavior: 'allow'; updatedInput: unknown }
  | { behavior: 'deny'; message: string };

const DETAIL_CAP = 4096;
const BUSY_STATUSES = new Set<AgentStatus>(['starting', 'working', 'awaiting_approval']);
const TAKEOVER_NOTE =
  'NOTE: you just took over as the lead of a team that already exists. You do not remember the earlier conversation. Before planning anything, call list_workers and list_panes to see the current team and what each member is doing.';

/** Text of a receipt row (what search and the exports see). */
export function receiptSummary(e: Pick<Extract<AgentEvent, { type: 'receipt' }>, 'commands' | 'more' | 'failed' | 'suspicious' | 'criteria'>): string {
  const n = e.commands.length + e.more;
  let base = `Recibo: ${n} ${n === 1 ? 'comando' : 'comandos'}${e.failed > 0 ? `, ${e.failed} falhou` : ''}`;
  if (e.criteria && e.criteria.length > 0) base = `${base} · ${criteriaLine(e.criteria)}`;
  return e.suspicious && e.suspicious.length > 0 ? `${base} · verde suspeito` : base;
}

/** Events that are persisted in the transcript (deltas and plain status changes are not). */
export function transcriptItem(e: AgentEvent): { kind: string; text: string; meta: unknown } | undefined {
  switch (e.type) {
    case 'user':
      return { kind: 'user', text: e.text, meta: e.thumbs || e.from ? { ...(e.thumbs && { thumbs: e.thumbs }), ...(e.from && { from: e.from }) } : undefined };
    case 'text.done':
      return { kind: 'text', text: e.text, meta: { itemId: e.itemId } };
    case 'tool.start':
      return { kind: 'tool.start', text: e.name, meta: { itemId: e.itemId, input: boundedMeta(e.input) } };
    case 'tool.end':
      return { kind: 'tool.end', text: e.output ?? '', meta: { itemId: e.itemId, ok: e.ok } };
    case 'approval.request':
      return { kind: 'approval.request', text: e.title, meta: { approvalId: e.approvalId, detail: e.detail, ...(e.actions && { actions: e.actions }) } };
    case 'approval.resolved':
      return { kind: 'approval.resolved', text: e.decision, meta: { approvalId: e.approvalId } };
    case 'turn.end':
      return { kind: 'turn.end', text: e.lastText, meta: { reason: e.reason } };
    case 'error':
      return { kind: 'error', text: e.message, meta: e.reason ? { reason: e.reason, ...(e.resetsAt !== undefined && { resetsAt: e.resetsAt }) } : undefined };
    case 'guard.block':
      return { kind: 'guard', text: e.rule, meta: { path: e.path, ...(e.released && { released: true }) } };
    case 'guard.flag':
      return { kind: 'guardFlag', text: e.rule, meta: { paths: e.paths } };
    case 'receipt':
      return { kind: 'receipt', text: receiptSummary(e), meta: { commands: e.commands, failed: e.failed, more: e.more, ...(e.suspicious && { suspicious: e.suspicious }), ...(e.criteria && { criteria: e.criteria }) } };
    case 'lead.status':
      return { kind: 'leadStatus', text: e.text, meta: { events: e.events, more: e.more } };
    default:
      return undefined;
  }
}

/** Makes text/tool item ids unique per agent run, so a restarted agent never reuses an id already shown. */
export function scopeItemId(e: AgentEvent, runId: string): AgentEvent {
  switch (e.type) {
    case 'text.delta':
    case 'text.done':
    case 'tool.start':
    case 'tool.end':
      return { ...e, itemId: `${runId}:${e.itemId}` };
    default:
      return e;
  }
}

function boundedMeta(v: unknown): unknown {
  let s: string | undefined;
  try {
    s = JSON.stringify(v);
  } catch {
    return undefined;
  }
  if (s === undefined || s.length <= READ_CAP_BYTES) return v;
  return `${s.slice(0, READ_CAP_BYTES)}...`;
}

function cap(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

export class AgentManager {
  private readonly running = new Map<string, Running>();
  private readonly sessionModels = new Map<string, string>();
  /** Last context fill per pane, tied to the session it was measured in (a cleared or swapped session drops it). */
  private readonly contexts = new Map<string, { sessionId: string | undefined; used: number; size?: number }>();
  readonly approvals: Approvals;
  private readonly factory: HarnessFactory;
  private readonly listeners = new Set<(paneId: string, e: AgentEvent, seq?: number) => void>();
  /** Team leads whose CLI was swapped: their next start gets a hand-over note. */
  private readonly takeover = new Set<string>();

  constructor(private readonly deps: AgentManagerDeps) {
    this.approvals = new Approvals((a, decision) => {
      this.handleEvent(a.paneId, { type: 'approval.resolved', approvalId: a.approvalId, decision });
      const rec = this.running.get(a.paneId);
      if (rec && rec.status === 'awaiting_approval' && this.approvals.pending(a.paneId).length === 0) {
        this.handleEvent(a.paneId, { type: 'status', status: 'working' });
      }
    });
    this.factory =
      deps.harnessFactory ??
      ((kind) => {
        if (kind === 'claude') return new ClaudeHarness({ log: deps.log, exeSetting: deps.store.settings.get<string>('agent.claude.path') });
        if (kind === 'codex') return new CodexHarness({ log: deps.log, exeSetting: deps.store.settings.get<string>('agent.codex.path') });
        return new AgyHarness({ log: deps.log, exeSetting: deps.store.settings.get<string>('agent.agy.path') });
      });
  }

  private agentPane(paneId: string): Extract<Pane, { kind: 'agent' }> {
    const pane = this.deps.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent') throw new AgentError('NOT_FOUND', 'agent pane not found');
    return pane;
  }

  private runningOrThrow(paneId: string): Running {
    const rec = this.running.get(paneId);
    if (!rec) throw new AgentError('BAD_REQUEST', 'agent is not running');
    return rec;
  }

  /** Subscribes to every agent event (after it was recorded and broadcast). Returns an unsubscribe function. */
  onEvent(fn: (paneId: string, e: AgentEvent, seq?: number) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Records and broadcasts an event the daemon itself produced for a pane (the guard's `guard.block`). */
  inject(paneId: string, e: AgentEvent): void {
    this.handleEvent(paneId, e);
  }

  isRunning(paneId: string): boolean {
    return this.running.has(paneId);
  }

  /** The model the CLI reported for the pane's current session (known after it starts; lost when the daemon restarts). */
  sessionModel(paneId: string): string | undefined {
    return this.sessionModels.get(paneId);
  }

  state(paneId: string): AgentState {
    const rec = this.running.get(paneId);
    const context = this.contextOf(paneId);
    return {
      status: rec?.status ?? 'exited',
      lastText: rec?.lastText ?? this.lastTextFromTranscript(paneId),
      pendingApprovals: this.approvals.pending(paneId),
      ...(context && { context }),
    };
  }

  /** Context fill of the pane's current session; undefined after "Limpar conversa", a new conversation or a CLI swap. */
  contextOf(paneId: string): { used: number; size?: number } | undefined {
    const c = this.contexts.get(paneId);
    if (!c) return undefined;
    const pane = this.deps.store.panes.get(paneId);
    const current = pane?.kind === 'agent' ? pane.config.sessionId : undefined;
    if (c.sessionId !== current) return undefined;
    return { used: c.used, ...(c.size !== undefined && { size: c.size }) };
  }

  /** Keeps the newest fill; `size` carries over from earlier events of the same session. */
  private trackContext(paneId: string, used: number, size: number | undefined): number | undefined {
    const pane = this.deps.store.panes.get(paneId);
    const sessionId = pane?.kind === 'agent' ? pane.config.sessionId : undefined;
    const prev = this.contexts.get(paneId);
    const keep = size ?? (prev && prev.sessionId === sessionId ? prev.size : undefined);
    this.contexts.set(paneId, { sessionId, used, ...(keep !== undefined && { size: keep }) });
    return keep;
  }

  private lastTextFromTranscript(paneId: string): string {
    const items = this.deps.store.transcript.listBefore(paneId, undefined, 50);
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it && it.kind === 'turn.end') return it.text;
    }
    return '';
  }

  async start(paneId: string): Promise<AgentState> {
    const pane = this.agentPane(paneId);
    if (this.running.has(paneId)) throw new AgentError('BAD_REQUEST', 'agent already running');
    const project = this.deps.store.projects.get(pane.projectId);
    if (!project) throw new AgentError('NOT_FOUND', 'project not found');

    let harness: Harness;
    try {
      harness = this.factory(harnessKindOf(pane.config.agent));
    } catch (e) {
      throw new AgentError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
    const role = pane.config.role;
    const token = this.deps.tokens.issue(paneId, role);
    const rec: Running = { runId: randomBytes(3).toString('hex'), harness, status: 'starting', lastText: '' };
    this.running.set(paneId, rec);
    try {
      await harness.start(
        {
          paneId,
          cwd: agentCwd(project.path, pane.config.worktree),
          ...(pane.config.model !== undefined && { model: pane.config.model }),
          ...(pane.config.sessionId !== undefined && { resumeSessionId: pane.config.sessionId }),
          role,
          permissionMode: normalizePermissionMode(pane.config.permissionMode),
          ...(isReadOnlyRole(pane.config.workerRole) && { readOnly: true }),
          ...(effectiveContext(pane.config) === 'lean' && { lean: true }),
          ...(role === 'worker' && !isReadOnlyRole(pane.config.workerRole) && this.deps.protectedFor && { protectedPaths: this.guardedGroups(pane) }),
          ...(role === 'master' && { systemPrompt: this.takeover.delete(paneId) ? `${masterPrompt}\n\n${TAKEOVER_NOTE}` : masterPrompt }),
          // Harness approvals offer no extra action, so `allow_always` cannot reach them (approve() refuses it).
          requestApproval: (info) => this.askUser(paneId, info.title, info.detail).decision.then((d) => (d === 'deny' ? 'deny' : 'allow')),
          mcp: {
            command: process.execPath,
            args: [this.deps.mcpEntry],
            env: { QUADRO_URL: this.deps.getUrl(), QUADRO_PANE_TOKEN: token },
          },
        },
        (e) => this.handleEvent(paneId, e),
      );
    } catch (e) {
      this.running.delete(paneId);
      this.deps.tokens.revoke(paneId);
      const message = e instanceof Error ? e.message : String(e);
      this.deps.log.error('agent start failed', { paneId, err: message });
      this.broadcastEvent(paneId, { type: 'error', message });
      this.broadcastEvent(paneId, { type: 'status', status: 'error', detail: message });
      throw new AgentError('BAD_REQUEST', message);
    }
    return this.state(paneId);
  }

  /**
   * Changes the CLI and/or model of an agent pane and starts it again. The pane (and so its place in the team)
   * stays; a different CLI cannot resume the old session, so it starts a fresh one. A team lead that
   * changed CLI is told in its system prompt that it took over an existing team.
   */
  async switchAgent(paneId: string, agent: AgentId, model: string | undefined, permissionMode?: Extract<Pane, { kind: 'agent' }>['config']['permissionMode']): Promise<Pane> {
    const pane = this.agentPane(paneId);
    const from = pane.config.agent;
    if (this.running.has(paneId)) await this.stop(paneId);
    this.sessionModels.delete(paneId);
    const { sessionId, model: _oldModel, ...rest } = pane.config;
    const same = from === agent;
    const m = model?.trim();
    const config = {
      ...rest,
      agent,
      ...(m ? { model: m } : {}),
      ...(same && sessionId !== undefined ? { sessionId } : {}),
      ...(permissionMode ? { permissionMode } : {}),
    };
    const updated = this.deps.store.panes.update(paneId, { config });
    if (!updated) throw new AgentError('NOT_FOUND', 'agent pane not found');
    this.deps.router.broadcast('pane.updated', updated);
    if (!same) {
      this.handleEvent(paneId, { type: 'text.done', itemId: `switch_${Date.now().toString(36)}`, text: `⟳ LLM trocado: ${from} → ${agent}${m ? ` (${m})` : ''}. A conversa anterior não passa para o novo agente.` });
      if (pane.config.role === 'master') this.takeover.add(paneId);
    }
    await this.start(paneId);
    return updated;
  }

  /**
   * Changes the context profile of an agent pane (lean = without the user's skills and MCP servers). Refused
   * with BUSY while the agent works; a running agent restarts and resumes its session with the new profile.
   */
  async setContext(paneId: string, context: ContextProfile): Promise<Pane> {
    const pane = this.agentPane(paneId);
    const rec = this.running.get(paneId);
    if (rec && BUSY_STATUSES.has(rec.status)) throw new AgentError('BUSY', 'agent is working; change the context when it is idle');
    const wasRunning = rec !== undefined;
    if (wasRunning) await this.stop(paneId);
    const updated = this.deps.store.panes.update(paneId, { config: { ...pane.config, context } });
    if (!updated) throw new AgentError('NOT_FOUND', 'agent pane not found');
    this.deps.router.broadcast('pane.updated', updated);
    if (wasRunning) await this.start(paneId);
    return updated;
  }

  private decorate(paneId: string, text: string): string {
    if (!this.deps.decorateSend) return text;
    try {
      return this.deps.decorateSend(paneId, text);
    } catch (e) {
      this.deps.log.warn('decorateSend failed', { paneId, err: e instanceof Error ? e.message : String(e) });
      return text;
    }
  }

  /** `from`: the agent that sent it (coordinator or lead); omitted for the user's own messages. */
  async send(paneId: string, text: string, images?: ImageAttachment[], from?: MessageFrom): Promise<void> {
    const rec = this.runningOrThrow(paneId);
    const thumbs = (images ?? []).flatMap((i) => (i.thumb ? [i.thumb] : []));
    this.handleEvent(paneId, { type: 'user', text, ...(thumbs.length > 0 && { thumbs }), ...(from && { from }) });
    await this.runBeforeSend(paneId);
    try {
      await rec.harness.send(this.decorate(paneId, text), images);
    } catch (e) {
      throw new AgentError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Sends an automatic message (lead events, §C3). The transcript records it as a `leadStatus` item instead
   * of a user message; the agent receives `event.text`.
   */
  async sendAuto(paneId: string, event: Extract<AgentEvent, { type: 'lead.status' }>): Promise<void> {
    const rec = this.runningOrThrow(paneId);
    this.handleEvent(paneId, event);
    await this.runBeforeSend(paneId);
    try {
      await rec.harness.send(this.decorate(paneId, event.text));
    } catch (e) {
      throw new AgentError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * A note from Quadro in the pane's transcript (shown as a status item). The agent does not receive it and
   * it does not change the pane's last reply.
   */
  notice(paneId: string, text: string): void {
    this.agentPane(paneId);
    this.handleEvent(paneId, { type: 'lead.status', text, events: [], more: 0 });
  }

  private async runBeforeSend(paneId: string): Promise<void> {
    if (!this.deps.beforeSend) return;
    try {
      await this.deps.beforeSend(paneId);
    } catch (err) {
      this.deps.log.warn('beforeSend failed', { paneId, err: err instanceof Error ? err.message : String(err) });
    }
  }

  async interrupt(paneId: string): Promise<void> {
    const rec = this.runningOrThrow(paneId);
    try {
      await rec.harness.interrupt();
    } catch (e) {
      throw new AgentError('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
  }

  async stop(paneId: string): Promise<void> {
    const rec = this.running.get(paneId);
    if (!rec) return;
    this.approvals.denyPane(paneId);
    await rec.harness.stop();
    // The harness reports 'exited', which cleans up; this covers a harness that did not.
    if (this.running.get(paneId) === rec) this.cleanup(paneId);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }

  approve(paneId: string, approvalId: string, decision: Decision): void {
    const pending = this.approvals.pending(paneId).find((p) => p.approvalId === approvalId);
    if (!pending) throw new AgentError('NOT_FOUND', 'approval not found');
    if (decision === 'allow_always' && !pending.actions?.includes('allow_always')) {
      throw new AgentError('BAD_REQUEST', 'this approval does not offer "allow always"');
    }
    this.approvals.resolve(approvalId, decision);
  }

  /** Called by POST /control/permission; resolves when the user decides (or the pane closes). */
  async requestPermission(
    paneId: string,
    req: { tool_name: string; input: unknown },
    onApprovalId?: (approvalId: string) => void,
  ): Promise<PermissionResult> {
    if (!this.running.has(paneId)) return { behavior: 'deny', message: 'agent pane is not running' };
    let detail: string;
    try {
      detail = JSON.stringify(req.input, null, 2) ?? '';
    } catch {
      detail = '';
    }
    const { approvalId, decision } = this.askUser(paneId, `Allow ${req.tool_name}?`, cap(detail, DETAIL_CAP));
    onApprovalId?.(approvalId);
    const d = await decision;
    return d === 'allow' ? { behavior: 'allow', updatedInput: req.input } : { behavior: 'deny', message: 'Denied by the user in Quadro' };
  }

  /**
   * Registers a user approval (event + transcript + status); shared by the MCP permission tool, protocol
   * harnesses and connector calls (which offer `allow_always`).
   */
  askUser(paneId: string, title: string, detail: string, actions?: readonly ApprovalAction[]): { approvalId: string; decision: Promise<Decision> } {
    if (!this.running.has(paneId)) return { approvalId: '', decision: Promise.resolve('deny') };
    return this.approvals.request(paneId, { title, detail, actions }, (a) => {
      this.handleEvent(paneId, { type: 'approval.request', approvalId: a.approvalId, title: a.title, detail: a.detail, ...(a.actions && { actions: a.actions }) });
      this.handleEvent(paneId, { type: 'status', status: 'awaiting_approval' });
    });
  }

  /** Denies a pending approval whose HTTP caller went away. */
  cancelApproval(approvalId: string): void {
    this.approvals.resolve(approvalId, 'deny');
  }

  async models(kind: 'claude' | 'codex' | 'agy'): Promise<string[]> {
    return this.factory(kind).listModels();
  }

  transcript(paneId: string, beforeSeq: number | undefined, limit: number) {
    this.agentPane(paneId);
    return {
      items: this.deps.store.transcript.listBefore(paneId, beforeSeq, limit),
      ...this.state(paneId),
    };
  }

  // ---- internals ------------------------------------------------------------

  private cleanup(paneId: string): void {
    this.running.delete(paneId);
    this.deps.tokens.revoke(paneId);
    this.approvals.denyPane(paneId);
  }

  private broadcastEvent(paneId: string, event: AgentEvent, seq?: number): void {
    this.deps.router.broadcast('agent.event', { paneId, event, ...(seq !== undefined && { seq }) });
  }

  private handleEvent(paneId: string, raw: AgentEvent): void {
    const rec = this.running.get(paneId);
    let e = rec ? scopeItemId(raw, rec.runId) : raw;
    if (e.type === 'context') {
      const size = this.trackContext(paneId, e.used, e.size);
      e = { type: 'context', used: e.used, ...(size !== undefined && { size }) };
    }
    if (e.type === 'status' && rec) rec.status = e.status;
    if (e.type === 'text.done' && rec) rec.lastText = e.text;
    if (e.type === 'turn.end' && rec) rec.lastText = e.lastText;
    if (e.type === 'session') {
      this.saveSession(paneId, e.sessionId);
      if (e.model) this.sessionModels.set(paneId, e.model);
    }

    const item = transcriptItem(e);
    let seq: number | undefined;
    if (item) {
      try {
        seq = this.deps.store.transcript.append(paneId, [item]);
      } catch (err) {
        // The pane may have been deleted while an event was in flight (FK).
        this.deps.log.warn('transcript append failed', { paneId, err: err instanceof Error ? err.message : String(err) });
      }
    }
    this.broadcastEvent(paneId, e, seq);
    for (const fn of this.listeners) {
      try {
        fn(paneId, e, seq);
      } catch (err) {
        this.deps.log.warn('agent event listener failed', { paneId, err: err instanceof Error ? err.message : String(err) });
      }
    }

    if (e.type === 'status' && e.status === 'exited') this.cleanup(paneId);
  }

  /** Groups the pane may not edit: the rules in effect minus what the user released for it. */
  guardedGroups(pane: Extract<Pane, { kind: 'agent' }>): { name: string; paths: string[] }[] {
    const released = new Set(pane.config.releasedRules ?? []);
    return (this.deps.protectedFor?.(pane.id) ?? []).filter((g) => !released.has(g.name));
  }

  private saveSession(paneId: string, sessionId: string): void {
    const pane = this.deps.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent' || pane.config.sessionId === sessionId) return;
    const updated = this.deps.store.panes.update(paneId, { config: { ...pane.config, sessionId } });
    if (updated) this.deps.router.broadcast('pane.updated', updated);
  }
}

export class AgentError extends Error {
  constructor(
    readonly code: 'BAD_REQUEST' | 'NOT_FOUND' | 'FORBIDDEN' | 'BUSY',
    message: string,
  ) {
    super(message);
  }
}
