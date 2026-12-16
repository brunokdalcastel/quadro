import { statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { MODEL_READ_CAP_BYTES, WAIT_MAX_MS } from '../../shared/limits.js';
import { isToolName, REGEX_MAX_LENGTH, ToolSchemas, type ToolArgs, type ToolName } from '../../shared/mcpSchemas.js';
import type { AgentEvent, AgentId, Pane, Worktree } from '../../shared/types.js';
import { createWorktree, isInsideWorktreeHome, removeWorktree, WorktreeError } from '../git/worktrees.js';
import type { TeamLimitGuard } from './teamLimits.js';
import { RetryCapError, type RetryCap } from './retryCap.js';
import { quotaHint } from './leadEvents.js';
import { messageFrom } from './messageFrom.js';
import type { AgentManager } from '../agents/agentManager.js';
import { deletePane } from '../panes/deletePane.js';
import type { Logger } from '../log.js';
import type { PtyManager } from '../pty/ptyManager.js';
import { defaultShell, resolveShell } from '../pty/shells.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { capText } from '../store/repos/transcriptRepo.js';
import { AGENT_SIZE, NOTE_SIZE, placeNear, TERMINAL_SIZE } from './layout.js';
import { canControl, type Caller } from './permissions.js';
import { WaitRegistry, type WaitOutcome } from './waits.js';
import type { CommandLog } from '../receipts/commandLog.js';
import type { TurnFlags } from '../rules/flagTurn.js';
import { SecretError, type SecretGate } from '../rules/secretGate.js';
import { renderCharter, renderWorkerPreamble, type RoleSpec, type TeamCharter } from '../../shared/teamCharter.js';
import { HANDOFF_INSTRUCTION, parseHandoff } from './handoff.js';
import { criteriaDone, criteriaLine } from '../../shared/criteria.js';
import { allowedConnectors, CONNECTORS_BRIEFING, projectConnectorNames, unknownInSubset } from '../connectors/access.js';
import { isolateDecision, parallelRefusal, type TeamWorker } from './parallel.js';
import { MemoryError, type ProjectMemoryService } from '../memory/projectMemory.js';
import type { ReceiptCriterion } from '../../shared/types.js';

export type OrchestratorErrorCode = 'BAD_REQUEST' | 'NOT_FOUND' | 'FORBIDDEN' | 'BUSY' | 'QUOTA_HOLD' | 'RETRY_CAP' | 'SECRET_IN_PROMPT' | 'PARALLEL_CAP';

export class OrchestratorError extends Error {
  constructor(
    readonly code: OrchestratorErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface OrchestratorDeps {
  store: Store;
  router: RpcRouter;
  pty: PtyManager;
  agents: AgentManager;
  waits: WaitRegistry;
  log: Logger;
  /** Team quota holds (B3): a held team's new turns are queued, not sent. */
  guard?: Pick<TeamLimitGuard, 'isHeld' | 'enqueue'>;
  /** Correction cap per worker (0.8). */
  retries?: Pick<RetryCap, 'reset' | 'beforeSend' | 'assertClosable' | 'state'>;
  /** Shell commands each agent ran and the protected-path flags, so a worker's result carries what it really did (0.8). */
  commands?: Pick<CommandLog, 'lastTurn' | 'turnStart'>;
  flags?: Pick<TurnFlags, 'since'>;
  /** Team charter of a lead (0.10, G1). */
  charterOf?: (leadId: string) => TeamCharter | undefined;
  /** Refuses instructions that carry a secret (0.10, G7). */
  secrets?: Pick<SecretGate, 'check'>;
  /** Done criteria in the lead's current turn (0.10, G4). */
  criteriaNow?: (leadId: string) => ReceiptCriterion[] | undefined;
  /** Project memory (0.10, G5): lead tools and what workers get in front of their first instruction. */
  memory?: ProjectMemoryService;
}

const TERMINAL_COLS = 120;
const TERMINAL_ROWS = 30;
const TRANSCRIPT_PAGE = 200;
const ITEM_OVERHEAD = 48;
const BUSY_STATUSES = new Set(['starting', 'working', 'awaiting_approval']);

/** Fixed note appended to the first instruction of a read-only worker. */
export function readOnlyBriefing(role: 'reviewer' | 'investigator'): string {
  const job = role === 'reviewer' ? 'You are a reviewer: read the diff and the command receipt' : 'You are an investigator: isolate the error or research the question';
  return `[Quadro] ${job}. You cannot edit files and must not run tests. Answer in plain text, with no plan.`;
}

/** Line added to an isolated worker's first instruction (B1). */
export function isolatedBriefing(wt: Worktree): string {
  return `You are working in a separate git worktree at ${wt.path} (branch ${wt.branch}). Ignored files such as node_modules or .env are not there; install or ask if needed.`;
}

const worktreeInfo = (p: Pane) => (p.kind === 'agent' && p.config.worktree ? { worktree: p.config.worktree.path, branch: p.config.worktree.branch, base: p.config.worktree.base } : {});

function fail(code: OrchestratorErrorCode, message: string): never {
  throw new OrchestratorError(code, message);
}

/** Runs a retry-cap check and turns its refusal into a `RETRY_CAP` tool error. */
function capped<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof RetryCapError) fail('RETRY_CAP', e.message);
    throw e;
  }
}

/** Implements the `quadro` MCP tools. Inputs are validated again here; the MCP process is not trusted. */
export class Orchestrator {
  private readonly d: OrchestratorDeps;
  /** Workers whose last turn ended on the CLI's usage limit (B4), told to the lead in wait results. */
  private readonly quota = new Map<string, { resetsAt?: number }>();

  constructor(deps: OrchestratorDeps) {
    this.d = deps;
    deps.agents.onEvent((paneId, e) => this.onAgentEvent(paneId, e));
  }

  private onAgentEvent(paneId: string, e: AgentEvent): void {
    if (e.type === 'error' && e.reason === 'quota') this.quota.set(paneId, e.resetsAt !== undefined ? { resetsAt: e.resetsAt } : {});
    else if (e.type === 'user' || e.type === 'lead.status') this.quota.delete(paneId);
    if (e.type === 'turn.end') this.d.waits.markTurnEnd(paneId);
    else if (e.type === 'status' && (e.status === 'exited' || e.status === 'error')) this.d.waits.markClosed(paneId);
  }

  async call(name: string, caller: Caller, rawArgs: unknown): Promise<unknown> {
    if (!isToolName(name)) fail('NOT_FOUND', `unknown tool ${name}`);
    if (caller.role !== 'master') fail('FORBIDDEN', 'orchestration tools are only available to master agents');
    const parsed = ToolSchemas[name].safeParse(rawArgs ?? {});
    if (!parsed.success) fail('BAD_REQUEST', `invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    this.announce(name, caller, parsed.data);
    return this.run(name, caller, parsed.data as never);
  }

  /** Tells the UI which owned pane a tool call is about, so the link between them can light up. */
  private announce(name: ToolName, caller: Caller, args: unknown): void {
    const a = args as Record<string, unknown>;
    const refs: unknown[] = [];
    switch (name) {
      case 'read_pane':
        refs.push(a['paneId']);
        break;
      case 'send_to_worker':
      case 'wait_for_worker':
      case 'read_worker_output':
      case 'interrupt_worker':
      case 'close_worker':
        refs.push(a['workerId']);
        break;
      case 'wait_for_any':
        if (Array.isArray(a['ids'])) refs.push(...a['ids']);
        break;
      case 'send_terminal_input':
      case 'read_terminal_output':
      case 'wait_for_terminal_pattern':
      case 'close_terminal':
        refs.push(a['terminalId']);
        break;
      default:
        return;
    }
    try {
      const m = this.master(caller);
      for (const ref of refs) {
        if (typeof ref !== 'string') continue;
        const target = this.resolve(m.projectId, ref);
        if (target.id !== m.id) this.d.router.broadcast('link.activity', { projectId: m.projectId, from: m.id, to: target.id, action: name });
      }
    } catch {
      /* the tool itself reports unknown panes */
    }
  }

  private run<N extends ToolName>(name: N, caller: Caller, args: ToolArgs<N>): Promise<unknown> | unknown {
    const a = args as never;
    switch (name) {
      case 'list_panes':
        return this.listPanes(caller);
      case 'read_pane':
        return this.readPane(caller, a);
      case 'spawn_worker':
        return this.spawnWorker(caller, a);
      case 'send_to_worker':
        return this.sendToWorker(caller, a);
      case 'wait_for_worker':
        return this.waitForWorker(caller, a);
      case 'wait_for_any':
        return this.waitForAny(caller, a);
      case 'read_worker_output':
        return this.readWorkerOutput(caller, a);
      case 'list_workers':
        return this.listWorkers(caller);
      case 'interrupt_worker':
        return this.interruptWorker(caller, a);
      case 'close_worker':
        return this.closeWorker(caller, a);
      case 'spawn_terminal':
        return this.spawnTerminal(caller, a);
      case 'send_terminal_input':
        return this.sendTerminalInput(caller, a);
      case 'read_terminal_output':
        return this.readTerminalOutput(caller, a);
      case 'wait_for_terminal_pattern':
        return this.waitForTerminalPattern(caller, a);
      case 'close_terminal':
        return this.closeTerminal(caller, a);
      case 'create_note':
        return this.createNote(caller, a);
      case 'notify_user':
        return this.notifyUser(caller, a);
      case 'get_team_charter':
        return this.getTeamCharter(caller);
      case 'check_done':
        return this.checkDone(caller);
      case 'remember_fact':
        return this.memoryCall(caller, (mem, lead) => mem.remember(lead, (a as ToolArgs<'remember_fact'>).text));
      case 'record_decision': {
        const d = a as ToolArgs<'record_decision'>;
        return this.memoryCall(caller, (mem, lead) => mem.decide(lead, d.decision, d.why));
      }
      case 'read_project_memory':
        return this.memoryCall(caller, (mem, lead) => mem.read(lead.projectId, (a as ToolArgs<'read_project_memory'>).decisions));
    }
    return undefined;
  }

  // ---- helpers ----------------------------------------------------------------

  private master(caller: Caller): Extract<Pane, { kind: 'agent' }> {
    const p = this.d.store.panes.get(caller.paneId);
    if (!p || p.kind !== 'agent') fail('NOT_FOUND', 'calling pane not found');
    return p;
  }

  /** A visible pane of the project, by id or by number. */
  resolve(projectId: string, ref: string): Pane {
    const byId = this.d.store.panes.get(ref);
    if (byId && byId.projectId === projectId && !byId.hidden) return byId;
    if (/^\d{1,6}$/.test(ref)) {
      const n = Number(ref);
      const byNumber = this.d.store.panes.listVisible(projectId).find((p) => p.number === n);
      if (byNumber) return byNumber;
    }
    return fail('NOT_FOUND', `pane ${ref} not found`);
  }

  private owned<K extends Pane['kind']>(caller: Caller, ref: string, kind: K): Extract<Pane, { kind: K }> {
    const m = this.master(caller);
    const p = this.resolve(m.projectId, ref);
    if (p.kind !== kind) fail('BAD_REQUEST', `pane ${ref} is not ${kind === 'agent' ? 'an agent' : `a ${kind}`}`);
    if (!canControl(caller, p)) fail('FORBIDDEN', `pane ${ref} was not created by you`);
    return p as Extract<Pane, { kind: K }>;
  }

  private rects(projectId: string) {
    return this.d.store.panes.listVisible(projectId).map((p) => p.rect);
  }

  ops() {
    return { store: this.d.store, router: this.d.router, pty: this.d.pty, agents: this.d.agents, onClosed: (id: string) => this.d.waits.markClosed(id) };
  }

  status(p: Pane): string | undefined {
    if (p.kind === 'agent') return this.d.agents.state(p.id).status;
    if (p.kind === 'terminal') return this.d.pty.isAlive(p.id) ? 'running' : 'exited';
    return undefined;
  }

  summary(p: Pane, byId: Map<string, Pane>) {
    const owner = p.ownerPaneId ? byId.get(p.ownerPaneId) : undefined;
    return {
      id: p.id,
      number: p.number,
      kind: p.kind,
      title: p.title,
      ...(p.kind === 'agent' && { agent: p.config.agent, role: p.config.role, ...(p.config.workerRole && { workerRole: p.config.workerRole }) }),
      ...(this.status(p) !== undefined && { status: this.status(p) }),
      ...(owner && { owner: owner.number }),
    };
  }

  /** Cursor from which the transcript's last items fit in `cap` bytes. */
  private tailCursor(paneId: string, cap: number): number {
    let used = 0;
    let before: number | undefined;
    let cursor = 0;
    for (;;) {
      const page = this.d.store.transcript.listBefore(paneId, before, TRANSCRIPT_PAGE);
      if (page.length === 0) return cursor;
      for (let i = page.length - 1; i >= 0; i--) {
        const it = page[i] as (typeof page)[number];
        used += Buffer.byteLength(it.text) + ITEM_OVERHEAD;
        if (used > cap) return i === page.length - 1 && before === undefined ? it.seq - 1 : it.seq;
        cursor = it.seq - 1;
      }
      if (page.length < TRANSCRIPT_PAGE) return 0;
      before = page[0]?.seq;
    }
  }

  /** Cursor right before the item holding the agent's last message (the turn end carries it whole), to read just that. */
  private lastTextCursor(paneId: string): number {
    const page = this.d.store.transcript.listBefore(paneId, undefined, TRANSCRIPT_PAGE);
    const it = page.findLast((i) => i.kind === 'turn.end') ?? page.findLast((i) => i.kind === 'text');
    return it ? it.seq - 1 : 0;
  }

  private latestSeq(paneId: string): number {
    return this.d.store.transcript.listBefore(paneId, undefined, 1).at(-1)?.seq ?? 0;
  }

  /** Transcript items after `sinceCursor`, bounded by `cap` bytes. */
  private readTranscript(paneId: string, sinceCursor: number, cap: number) {
    const items: { seq: number; kind: string; text: string }[] = [];
    let used = 0;
    let cursor = sinceCursor;
    let truncated = false;
    outer: for (;;) {
      const page = this.d.store.transcript.list(paneId, cursor, TRANSCRIPT_PAGE);
      if (page.length === 0) break;
      for (const it of page) {
        const room = cap - used - ITEM_OVERHEAD;
        if (room <= 0 && items.length > 0) {
          truncated = true;
          break outer;
        }
        const text = capText(it.text, Math.max(room, 1024));
        items.push({ seq: it.seq, kind: it.kind, text });
        used += Buffer.byteLength(text) + ITEM_OVERHEAD;
        cursor = it.seq;
      }
      if (page.length < TRANSCRIPT_PAGE) break;
    }
    return { items, nextCursor: cursor, truncated };
  }

  private workerResult(paneId: string, outcome: WaitOutcome) {
    if (outcome === 'done') this.d.waits.consume(paneId);
    const st = this.d.agents.state(paneId);
    const lastText = capText(st.lastText, MODEL_READ_CAP_BYTES);
    const cut = lastText.length < st.lastText.length;
    const commands = this.d.commands?.lastTurn(paneId);
    const turnStart = this.d.commands?.turnStart(paneId);
    const edits = turnStart === undefined ? [] : (this.d.flags?.since(paneId, turnStart) ?? []).map((f) => ({ rule: f.rule, paths: f.paths }));
    return {
      workerId: paneId,
      status: st.status,
      lastText,
      ...(cut && { lastTextTruncated: true, lastTextCursor: this.lastTextCursor(paneId) }),
      cursor: this.latestSeq(paneId),
      ...(commands && { commands: commands.map((c) => ({ command: c.command, ok: c.ok, ...(c.exitCode !== undefined && { exitCode: c.exitCode }), durationMs: c.durationMs, tail: c.tail })) }),
      ...(edits.length > 0 && { protectedEdits: edits }),
      ...(outcome === 'timeout' && { timedOut: true }),
      ...(outcome === 'closed' && { closed: true }),
      ...this.handoffInfo(paneId, outcome, st.status, st.lastText),
      ...this.quotaInfo(paneId),
    };
  }

  /** `handoff` (or `handoffMissing`) of a worker whose turn ended, plus the role's contract output to compare (0.10, G3). */
  private handoffInfo(paneId: string, outcome: WaitOutcome, status: string, lastText: string) {
    const pane = this.d.store.panes.get(paneId);
    const roleId = pane?.kind === 'agent' ? pane.config.roleId : undefined;
    const lead = pane?.ownerPaneId;
    const output = roleId !== undefined && lead !== undefined ? this.d.charterOf?.(lead)?.roles.find((r) => r.id === roleId)?.output : undefined;
    const contract = output ? { contractOutput: output } : {};
    if (outcome !== 'done' || BUSY_STATUSES.has(status)) return contract;
    const h = parseHandoff(lastText);
    return h ? { handoff: h, ...contract } : { handoffMissing: true, ...contract };
  }

  /** `quota` field for a worker that hit its CLI's usage limit, with what the lead can do about it. */
  private quotaInfo(paneId: string) {
    const q = this.quota.get(paneId);
    const p = this.d.store.panes.get(paneId);
    if (!q || !p || p.kind !== 'agent') return {};
    return {
      quota: {
        ...(q.resetsAt !== undefined && { resetsAt: new Date(q.resetsAt * 1000).toISOString() }),
        hint: quotaHint(`Worker ${p.number} "${p.title}"`, p.config.agent, q.resetsAt),
      },
    };
  }

  // ---- tools ------------------------------------------------------------------

  private listPanes(caller: Caller) {
    return this.listPanesIn(this.master(caller).projectId);
  }

  /** Every visible pane of a project (shared with the coordinator tools). */
  listPanesIn(projectId: string) {
    const all = this.d.store.panes.listVisible(projectId);
    const byId = new Map(all.map((p) => [p.id, p]));
    return { panes: all.map((p) => this.summary(p, byId)) };
  }

  private readPane(caller: Caller, a: ToolArgs<'read_pane'>) {
    return this.readPaneIn(this.master(caller).projectId, a.paneId, a.sinceCursor, false, a.maxBytes);
  }

  /**
   * Reads a visible pane of a project, at most `cap` bytes (MODEL_READ_CAP_BYTES unless the model asked for more).
   * With `fromTail`, a missing cursor means "the latest `cap` bytes"
   * instead of "from the beginning" (the coordinator wants the recent part).
   */
  async readPaneIn(projectId: string, ref: string, sinceCursor: number | undefined, fromTail = false, cap: number = MODEL_READ_CAP_BYTES) {
    const p = this.resolve(projectId, ref);
    const a = { sinceCursor: sinceCursor ?? (fromTail && p.kind === 'agent' ? this.tailCursor(p.id, cap) : undefined) };
    switch (p.kind) {
      case 'note':
        const body = this.d.store.notes.get(p.id).body;
        const text = capText(body, cap);
        return { kind: 'note', text, ...(text.length < body.length && { truncated: true }) };
      case 'label':
        return { kind: 'label', text: p.title };
      case 'terminal': {
        const r = await this.d.pty.readLines(p.id, a.sinceCursor, cap);
        if (!r) return { kind: 'terminal', text: '', nextCursor: 0, truncated: false, running: false };
        return { kind: 'terminal', text: r.text, nextCursor: r.nextLine, truncated: r.truncated, running: this.d.pty.isAlive(p.id) };
      }
      case 'agent': {
        const t = this.readTranscript(p.id, a.sinceCursor ?? 0, cap);
        return { kind: 'agent', status: this.d.agents.state(p.id).status, ...t };
      }
    }
  }

  /** Refuses (SECRET_IN_PROMPT) a text that looks like it carries a secret; shared with the coordinator tools. */
  assertNoSecret(callerPaneId: string, texts: readonly string[]): void {
    try {
      this.d.secrets?.check(callerPaneId, texts);
    } catch (e) {
      if (e instanceof SecretError) fail('SECRET_IN_PROMPT', `SECRET_IN_PROMPT: ${e.message}`);
      throw e;
    }
  }

  /** Memory tools of a team lead (0.10, G5); the coordinator has its own copy in CoordinatorTools. */
  private memoryCall<T>(caller: Caller, fn: (mem: ProjectMemoryService, lead: Extract<Pane, { kind: 'agent' }>) => T): T {
    const m = this.master(caller);
    if (m.config.role !== 'master') fail('FORBIDDEN', 'the project memory tools are for team leads and the coordinator');
    if (!this.d.memory) fail('BAD_REQUEST', 'project memory is not available');
    try {
      return fn(this.d.memory, m);
    } catch (e) {
      if (e instanceof MemoryError) fail('BAD_REQUEST', e.message);
      throw e;
    }
  }

  /** Done criteria in the lead's current turn (0.10, G4). The rule decides; the lead only reads. */
  private checkDone(caller: Caller) {
    const m = this.master(caller);
    const items = this.d.criteriaNow?.(m.id);
    if (!items) return { criteria: [], done: false, hint: 'The team charter has no done criteria.' };
    const done = criteriaDone(items);
    const missing = items.filter((i) => i.state !== 'provado' && i.state !== 'conferido');
    return {
      criteria: items,
      done,
      summary: criteriaLine(items),
      ...(missing.length > 0 && {
        hint: 'Not done yet. Run the missing commands (exit code 0) in this turn; "conferir" items are checked by the user in Quadro, so list them in your reply. "provado, mas suspeito" means a protected path was edited in this turn.',
      }),
    };
  }

  private getTeamCharter(caller: Caller) {
    const charter = this.d.charterOf?.(this.master(caller).id);
    if (!charter) return { charter: null, hint: 'The user has not set a team charter for this team. Plan as usual.' };
    return { charter, text: renderCharter(charter) };
  }

  /** The charter role a worker plays, refused when the id is not in the charter. */
  private roleOf(charter: TeamCharter | undefined, roleId: string | undefined): RoleSpec | undefined {
    if (roleId === undefined) return undefined;
    const role = charter?.roles.find((r) => r.id === roleId);
    if (!role) fail('BAD_REQUEST', charter && charter.roles.length > 0 ? `unknown roleId ${roleId}; the charter has: ${charter.roles.map((r) => r.id).join(', ')}` : `unknown roleId ${roleId}; the team charter has no roles`);
    return role;
  }

  private async spawnWorker(caller: Caller, args: ToolArgs<'spawn_worker'>) {
    const m = this.master(caller);
    if (this.d.guard?.isHeld(m.id)) fail('QUOTA_HOLD', 'team is paused by its quota limit or task token budget; wait or ask the user to release it');
    this.assertNoSecret(m.id, [args.prompt]);
    const charter = this.d.charterOf?.(m.id);
    const role = this.roleOf(charter, args.roleId);
    // The charter role sets the worker's mode; the model keeps the CLI it chose.
    const a = role ? { ...args, role: role.workerRole } : args;
    const team = this.teamWorkers(m.id);
    const refusal = parallelRefusal(team, charter?.limits.maxParallel);
    if (refusal) fail('PARALLEL_CAP', `PARALLEL_CAP: ${refusal}`);
    const iso = isolateDecision(charter?.limits.isolate, a.isolate === true, a.role === 'implementer', team);
    const agent: AgentId = a.agent === 'agy' ? 'antigravity' : a.agent;
    if (a.role !== 'implementer' && agent === 'antigravity') {
      fail('BAD_REQUEST', 'antigravity cannot run read-only workers yet; use claude or codex for reviewer/investigator');
    }
    const rect = placeNear(m.rect, AGENT_SIZE, this.rects(m.projectId));
    const pane = this.d.store.panes.create({
      projectId: m.projectId,
      kind: 'agent',
      ...(a.title !== undefined && { title: a.title }),
      rect,
      ownerPaneId: m.id,
      config: {
        agent,
        role: 'worker',
        ...(a.role !== 'implementer' && { workerRole: a.role }),
        ...(a.fullContext === true && { context: 'full' as const }),
        permissionMode: m.config.permissionMode,
        ...(a.model !== undefined && { model: a.model }),
        ...(a.prompt.length <= 64 * 1024 && a.prompt.trim() !== '' && { briefing: a.prompt }),
        ...(role && { roleId: role.id }),
        ...(a.connectors !== undefined && { connectors: [...new Set(a.connectors)] }),
      },
    });
    let worktree: Worktree | undefined;
    let isolationSkipped: string | undefined;
    if (iso.isolate) {
      const project = this.d.store.projects.get(m.projectId);
      try {
        if (!project) fail('NOT_FOUND', 'project not found');
        worktree = await createWorktree(project.path, pane.number, a.title ?? `worker ${pane.number}`);
      } catch (e) {
        // Isolation the charter asked for (not the lead) never blocks a worker: without git it runs in the project.
        if (e instanceof WorktreeError && a.isolate !== true && e.code !== 'GIT_FAILED' && e.code !== 'BAD_PATH') {
          isolationSkipped = `${iso.reason ?? 'team charter'}, but ${e.message}`;
        } else {
          this.d.store.panes.delete(pane.id);
          if (e instanceof WorktreeError) fail('BAD_REQUEST', `cannot isolate the worker: ${e.message}`);
          throw e;
        }
      }
      if (worktree) this.d.store.panes.update(pane.id, { config: { ...pane.config, worktree } });
    }
    // The pane is announced only after the agent runs, so the UI does not auto-start it a second time.
    try {
      await this.d.agents.start(pane.id);
    } catch (e) {
      this.d.store.panes.delete(pane.id);
      if (worktree) await removeWorktree(worktree, { force: false }).catch(() => undefined);
      fail('BAD_REQUEST', `could not start ${agent}: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.d.retries?.reset(pane.id);
    this.d.router.broadcast('pane.created', this.d.store.panes.get(pane.id) ?? pane);
    this.d.waits.markSent(pane.id);
    const memory = this.d.memory?.forWorker(m.projectId, a.memory ?? charter?.memory ?? 'facts+decisions');
    const preamble = renderWorkerPreamble({ role, ...(charter && { dont: charter.dont }), memory, handoff: HANDOFF_INSTRUCTION });
    const projectConnectors = this.d.store.connectors ? projectConnectorNames(this.d.store.connectors, m.projectId) : [];
    const workerConnectors = allowedConnectors({ role: 'worker', projectEnabled: projectConnectors, workerSubset: a.connectors });
    const connectorsIgnored = a.connectors ? unknownInSubset(a.connectors, projectConnectors) : [];
    const prompt = [preamble, a.prompt, worktree ? isolatedBriefing(worktree) : '', a.role !== 'implementer' ? readOnlyBriefing(a.role) : '', workerConnectors.length > 0 ? CONNECTORS_BRIEFING : ''].filter(Boolean).join('\n\n');
    try {
      await this.d.agents.send(pane.id, prompt, undefined, messageFrom(m, 'lead'));
    } catch (e) {
      this.d.waits.markClosed(pane.id);
      fail('BAD_REQUEST', `worker ${pane.number} started but the prompt was not delivered: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { workerId: pane.id, number: pane.number, role: a.role, ...(role && { roleId: role.id }), ...(this.d.retries && { retryCap: this.d.retries.state(pane.id).retry.cap }), ...(worktree && { worktree: worktree.path, branch: worktree.branch, base: worktree.base }), ...(worktree && iso.isolate && iso.reason !== undefined && { isolated: true, isolatedReason: iso.reason }), ...(isolationSkipped !== undefined && { isolationSkipped }), ...(a.connectors !== undefined && { connectors: workerConnectors }), ...(connectorsIgnored.length > 0 && { connectorsIgnored: `not enabled in this project: ${connectorsIgnored.join(', ')}` }) };
  }

  /** The lead's workers with their agent status (for the parallel cap and auto isolation). */
  private teamWorkers(leadId: string): TeamWorker[] {
    const lead = this.d.store.panes.get(leadId);
    if (!lead) return [];
    return this.d.store.panes
      .listByProject(lead.projectId)
      .filter((p): p is Extract<Pane, { kind: 'agent' }> => p.kind === 'agent' && p.ownerPaneId === leadId && p.config.role === 'worker')
      .map((p) => ({
        id: p.id,
        number: p.number,
        title: p.title,
        status: this.d.agents.isRunning(p.id) ? this.d.agents.state(p.id).status : 'stopped',
        implementer: p.config.workerRole === undefined,
      }));
  }

  private async sendToWorker(caller: Caller, a: ToolArgs<'send_to_worker'>) {
    const w = this.owned(caller, a.workerId, 'agent');
    this.assertNoSecret(caller.paneId, [a.message]);
    const commit = this.d.retries ? capped(() => this.d.retries!.beforeSend(w)) : () => undefined;
    if (this.d.guard?.isHeld(w.id)) {
      const position = this.d.guard.enqueue(w, a.message, messageFrom(this.master(caller), 'lead'));
      commit();
      return { workerId: w.id, held: true, position, reason: 'team is paused by its quota limit or task token budget; the message is delivered when the window resets or the user releases the team' };
    }
    if (!BUSY_STATUSES.has(this.d.agents.isRunning(w.id) ? this.d.agents.state(w.id).status : 'stopped')) {
      const lead = this.master(caller);
      const refusal = parallelRefusal(this.teamWorkers(lead.id), this.d.charterOf?.(lead.id)?.limits.maxParallel, w.id);
      if (refusal) fail('PARALLEL_CAP', `PARALLEL_CAP: ${refusal}`);
    }
    if (!this.d.agents.isRunning(w.id)) {
      try {
        await this.d.agents.start(w.id); // resumes the stored session
      } catch (e) {
        fail('BAD_REQUEST', `worker is not running and could not be restarted: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else if (BUSY_STATUSES.has(this.d.agents.state(w.id).status)) {
      fail('BUSY', 'worker is still working; use wait_for_worker first');
    }
    this.d.waits.markSent(w.id);
    try {
      await this.d.agents.send(w.id, a.message, undefined, messageFrom(this.master(caller), 'lead'));
    } catch (e) {
      this.d.waits.markTurnEnd(w.id);
      this.d.waits.consume(w.id);
      fail('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
    commit();
    return { workerId: w.id, sent: true };
  }

  private async waitForWorker(caller: Caller, a: ToolArgs<'wait_for_worker'>) {
    const w = this.owned(caller, a.workerId, 'agent');
    const outcome = await this.d.waits.waitForTurnEnd(w.id, Math.min(a.timeoutMs, WAIT_MAX_MS));
    return this.workerResult(w.id, outcome);
  }

  private async waitForAny(caller: Caller, a: ToolArgs<'wait_for_any'>) {
    const ids = [...new Set(a.ids.map((ref) => this.owned(caller, ref, 'agent').id))];
    const r = await this.d.waits.waitForAny(ids, Math.min(a.timeoutMs, WAIT_MAX_MS));
    if (r.paneId === undefined) return { timedOut: true, ids };
    return this.workerResult(r.paneId, r.outcome);
  }

  private readWorkerOutput(caller: Caller, a: ToolArgs<'read_worker_output'>) {
    const w = this.owned(caller, a.workerId, 'agent');
    const t = this.readTranscript(w.id, a.sinceCursor ?? 0, a.maxBytes ?? MODEL_READ_CAP_BYTES);
    if (!t.truncated) this.d.waits.consume(w.id);
    return { workerId: w.id, status: this.d.agents.state(w.id).status, ...worktreeInfo(w), ...this.quotaInfo(w.id), ...t };
  }

  private listWorkers(caller: Caller) {
    const m = this.master(caller);
    const all = this.d.store.panes.listVisible(m.projectId);
    const byId = new Map(all.map((p) => [p.id, p]));
    const workers = all.filter((p) => canControl(caller, p) && p.kind === 'agent').map((p) => ({ ...this.summary(p, byId), ...worktreeInfo(p), unread: this.d.waits.hasUnread(p.id) }));
    return { workers };
  }

  private async interruptWorker(caller: Caller, a: ToolArgs<'interrupt_worker'>) {
    const w = this.owned(caller, a.workerId, 'agent');
    if (!this.d.agents.isRunning(w.id)) fail('BAD_REQUEST', 'worker is not running');
    try {
      await this.d.agents.interrupt(w.id);
    } catch (e) {
      fail('BAD_REQUEST', e instanceof Error ? e.message : String(e));
    }
    return { workerId: w.id, interrupted: true };
  }

  private async closeWorker(caller: Caller, a: ToolArgs<'close_worker'>) {
    const w = this.owned(caller, a.workerId, 'agent');
    if (this.d.retries) capped(() => this.d.retries!.assertClosable(w));
    const r = await deletePane(this.ops(), w.id, { worktreePolicy: 'keep-if-dirty' });
    const wt = r?.worktree;
    if (wt && 'kept' in wt) return { workerId: w.id, closed: true, kept: wt.path, branch: wt.branch, reason: 'uncommitted changes' };
    if (wt && 'error' in wt) return { workerId: w.id, closed: true, kept: wt.path, branch: wt.branch, reason: wt.error };
    return { workerId: w.id, closed: true, ...(wt && wt.branchKept && w.config.worktree && { branchKept: w.config.worktree.branch }) };
  }

  private async spawnTerminal(caller: Caller, a: ToolArgs<'spawn_terminal'>) {
    const m = this.master(caller);
    const project = this.d.store.projects.get(m.projectId);
    if (!project) fail('NOT_FOUND', 'project not found');
    const cwd = a.cwd === undefined ? project.path : resolve(project.path, a.cwd);
    const rel = relative(project.path, cwd);
    const inProject = !rel.startsWith('..') && !isAbsolute(rel);
    if (!inProject && !this.inOwnWorktree(caller, cwd)) fail('BAD_REQUEST', 'cwd must be inside the project or the worktree of one of your workers');
    let isDir = false;
    try {
      isDir = statSync(cwd).isDirectory();
    } catch {
      /* reported below */
    }
    if (!isDir) fail('BAD_REQUEST', 'cwd is not an existing directory');

    const shell = defaultShell();
    const pane = this.d.store.panes.create({
      projectId: m.projectId,
      kind: 'terminal',
      rect: placeNear(m.rect, TERMINAL_SIZE, this.rects(m.projectId)),
      ownerPaneId: m.id,
      config: { shell: shell.id, cwd, ...(a.command !== undefined && { command: a.command }) },
    });
    try {
      this.d.pty.open({ paneId: pane.id, shell: resolveShell(shell.id), cwd, cols: TERMINAL_COLS, rows: TERMINAL_ROWS, ...(a.command !== undefined && { command: a.command }) });
    } catch (e) {
      this.d.store.panes.delete(pane.id);
      this.d.log.warn('spawn_terminal failed', { err: e instanceof Error ? e.message : String(e) });
      fail('BAD_REQUEST', 'failed to start the shell');
    }
    this.d.router.broadcast('pane.created', pane);
    return { terminalId: pane.id, number: pane.number };
  }

  /** True when `dir` is inside the worktree of a worker this lead controls. */
  private inOwnWorktree(caller: Caller, dir: string): boolean {
    const m = this.master(caller);
    return this.d.store.panes.listByProject(m.projectId).some((p) => {
      if (p.kind !== 'agent' || !p.config.worktree || !canControl(caller, p)) return false;
      const wt = p.config.worktree;
      const rel = relative(wt.path, dir);
      return isInsideWorktreeHome(wt.repoRoot, wt.path) && !rel.startsWith('..') && !isAbsolute(rel);
    });
  }

  private sendTerminalInput(caller: Caller, a: ToolArgs<'send_terminal_input'>) {
    const t = this.owned(caller, a.terminalId, 'terminal');
    if (!this.d.pty.isAlive(t.id)) fail('BAD_REQUEST', 'terminal is not running');
    this.d.pty.input(t.id, a.enter ? `${a.input}\r` : a.input);
    return { terminalId: t.id, sent: true };
  }

  private async readTerminalOutput(caller: Caller, a: ToolArgs<'read_terminal_output'>) {
    const m = this.master(caller);
    const t = this.resolve(m.projectId, a.terminalId);
    if (t.kind !== 'terminal') fail('BAD_REQUEST', 'pane is not a terminal');
    const r = await this.d.pty.readLines(t.id, a.sinceLine);
    if (!r) return { terminalId: t.id, text: '', nextLine: 0, truncated: false, running: false };
    return { terminalId: t.id, text: r.text, nextLine: r.nextLine, truncated: r.truncated, running: this.d.pty.isAlive(t.id) };
  }

  private async waitForTerminalPattern(caller: Caller, a: ToolArgs<'wait_for_terminal_pattern'>) {
    const t = this.owned(caller, a.terminalId, 'terminal');
    if (a.regex.length > REGEX_MAX_LENGTH) fail('BAD_REQUEST', 'regex too long');
    let re: RegExp;
    try {
      re = new RegExp(a.regex);
    } catch {
      return fail('BAD_REQUEST', 'invalid regular expression');
    }
    if (!this.d.pty.isAlive(t.id)) fail('BAD_REQUEST', 'terminal is not running');
    try {
      const match = await this.d.pty.waitForPattern(t.id, re, Math.min(a.timeoutMs, WAIT_MAX_MS));
      return { terminalId: t.id, matched: true, match: capText(match, 4096) };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith('timeout')) return { terminalId: t.id, matched: false, timedOut: true };
      return { terminalId: t.id, matched: false, closed: true, reason: msg };
    }
  }

  private async closeTerminal(caller: Caller, a: ToolArgs<'close_terminal'>) {
    const t = this.owned(caller, a.terminalId, 'terminal');
    await deletePane(this.ops(), t.id);
    return { terminalId: t.id, closed: true };
  }

  private createNote(caller: Caller, a: ToolArgs<'create_note'>) {
    const m = this.master(caller);
    const pane = this.d.store.panes.create({
      projectId: m.projectId,
      kind: 'note',
      title: a.title,
      rect: placeNear(m.rect, NOTE_SIZE, this.rects(m.projectId)),
      ownerPaneId: m.id,
      config: {},
    });
    this.d.store.notes.save(pane.id, a.body);
    this.d.router.broadcast('pane.created', pane);
    return { noteId: pane.id, number: pane.number };
  }

  private notifyUser(caller: Caller, a: ToolArgs<'notify_user'>) {
    const m = this.master(caller);
    this.d.router.broadcast('notify', { projectId: m.projectId, paneId: m.id, message: a.message });
    return { delivered: true };
  }
}
