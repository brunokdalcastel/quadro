import type { ChildProcess } from 'node:child_process';
import type { ImageAttachment } from '../../../shared/images.js';
import { codexUserInput } from '../images.js';
import { codexUsageWindows, type UsageWindow } from '../../../shared/usage.js';
import { killTree } from '../../pty/killTree.js';
import { nullLogger, type Logger } from '../../log.js';
import { resolveAgentCommand, spawnAgentCommand, type SpawnedAgent } from '../exe.js';
import { JsonRpcClient } from '../jsonRpc.js';
import { NdjsonReader } from '../ndjson.js';
import type { AgentEvent, Harness, StartOptions } from '../types.js';
import { readCodexTables } from './codexUserConfig.js';
import { buildCodexArgs, CODEX_FALLBACK_MODELS, codexPolicy, type CodexPolicy } from './codexArgs.js';
import { mapCodexNotification, newCodexState, type CodexState } from './mapEvents.js';
import type { CommandExecutionRequestApprovalParams } from './protocol/v2/CommandExecutionRequestApprovalParams.js';
import type { FileChangeRequestApprovalParams } from './protocol/v2/FileChangeRequestApprovalParams.js';
import { assessCommandRisk } from '../riskyCommand.js';
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse.js';
import type { ModelListResponse } from './protocol/v2/ModelListResponse.js';
import type { ThreadResumeResponse } from './protocol/v2/ThreadResumeResponse.js';
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse.js';
import type { TurnStartParams } from './protocol/v2/TurnStartParams.js';
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse.js';

type SpawnFn = (args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => SpawnedAgent;

export interface CodexHarnessDeps {
  log?: Logger;
  /** Value of the `agent.codex.path` setting. */
  exeSetting?: string | undefined;
  /** Overrides exe resolution (tests use `node fake-codex.mjs`). */
  spawnOverride?: SpawnFn;
}

const INIT_TIMEOUT_MS = 30_000;
const THREAD_TIMEOUT_MS = 60_000;
const MODELS_TTL_MS = 10 * 60_000;
const DETAIL_CAP = 4096;

const CLIENT_INFO = { name: 'quadro', title: 'Quadro', version: '0.1.0' } as const;

let modelsCache: { at: number; models: string[] } | undefined;

function cap(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

interface Session {
  proc: SpawnedAgent;
  rpc: JsonRpcClient;
}

export class CodexHarness implements Harness {
  readonly kind = 'codex' as const;
  private session: Session | undefined;
  private emit: (e: AgentEvent) => void = () => {};
  private state: CodexState = newCodexState();
  private threadId: string | undefined;
  private paneId = '';
  private stopping = false;
  private readonly log: Logger;

  constructor(private readonly deps: CodexHarnessDeps = {}) {
    this.log = deps.log ?? nullLogger;
  }

  private spawn(args: string[], cwd: string, env: NodeJS.ProcessEnv): SpawnedAgent {
    return this.deps.spawnOverride
      ? this.deps.spawnOverride(args, { cwd, env })
      : spawnAgentCommand(resolveAgentCommand('codex', { setting: this.deps.exeSetting }), args, { cwd, env });
  }

  /** Wires a spawned app-server to a JSON-RPC client. */
  private connect(proc: SpawnedAgent, onJunk: (line: string) => void): JsonRpcClient {
    const child = proc.child;
    const rpc = new JsonRpcClient({
      send: (msg) => {
        const stdin = child.stdin;
        if (!stdin || stdin.destroyed || !stdin.writable) throw new Error('agent is not running');
        stdin.write(`${JSON.stringify(msg)}\n`);
      },
      defaultTimeoutMs: THREAD_TIMEOUT_MS,
    });
    child.stdin?.on('error', (e) => this.log.warn('codex stdin error', { paneId: this.paneId, err: e.message }));
    if (child.stdout) NdjsonReader(child.stdout, (obj) => rpc.handleMessage(obj), onJunk);
    return rpc;
  }

  async start(opts: StartOptions, emit: (e: AgentEvent) => void): Promise<void> {
    if (this.session) throw new Error('agent already started');
    this.emit = emit;
    this.paneId = opts.paneId;
    this.state = newCodexState();
    this.stopping = false;
    emit({ type: 'status', status: 'starting' });

    const policy = codexPolicy(opts.permissionMode, opts.readOnly === true);
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.mcp.env };
    const proc = this.spawn(buildCodexArgs(opts.mcp, opts.lean ? readCodexTables(this.log) : undefined), opts.cwd, env);
    const child = proc.child;
    const rpc = this.connect(proc, (junk) => this.log.warn('codex non-json line', { paneId: opts.paneId, bytes: junk.length }));
    this.session = { proc, rpc };

    child.on('error', (e) => {
      this.log.error('codex spawn error', { paneId: opts.paneId, err: e.message });
      emit({ type: 'error', message: `failed to run codex: ${e.message}` });
      rpc.close(e);
    });
    child.once('exit', (code, signal) => this.onExit(child, proc, rpc, code, signal));

    rpc.onNotification('*', (params, method) => {
      for (const ev of mapCodexNotification(method, params, this.state)) emit(ev);
    });
    this.registerApprovalHandlers(rpc, policy, opts);

    try {
      await rpc.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null }, INIT_TIMEOUT_MS);
      rpc.notify('initialized');
      const common = {
        cwd: opts.cwd,
        approvalPolicy: policy.approvalPolicy,
        sandbox: policy.sandbox,
        ...(opts.model !== undefined && { model: opts.model }),
        ...(opts.systemPrompt !== undefined && { developerInstructions: opts.systemPrompt }),
      };
      if (opts.resumeSessionId) {
        const r = await rpc.request<ThreadResumeResponse>('thread/resume', { threadId: opts.resumeSessionId, ...common });
        this.threadId = r.thread.id;
        emit({ type: 'session', sessionId: r.thread.id, model: r.model });
      } else {
        const r = await rpc.request<ThreadStartResponse>('thread/start', common);
        this.threadId = r.thread.id;
        emit({ type: 'session', sessionId: r.thread.id, model: r.model });
      }
    } catch (e) {
      await this.stop().catch(() => {});
      throw e;
    }
    emit({ type: 'status', status: 'idle' });
  }

  private registerApprovalHandlers(rpc: JsonRpcClient, policy: CodexPolicy, opts: StartOptions): void {
    const ask = async (title: string, detail: string): Promise<'allow' | 'deny'> => {
      if (!opts.requestApproval) return 'deny';
      return opts.requestApproval({ title, detail: cap(detail, DETAIL_CAP) });
    };

    rpc.onRequest('item/commandExecution/requestApproval', async (raw) => {
      const p = raw as CommandExecutionRequestApprovalParams;
      const risk = assessCommandRisk(p.command ?? '');
      if (policy.autoAcceptSafeCommands && !risk.risky) return { decision: 'accept' };
      const lines = [risk.reason ? `Parece arriscado: ${risk.reason}` : '', p.reason ?? '', p.command ?? '', p.cwd ? `cwd: ${p.cwd}` : ''].filter((l) => l.length > 0);
      const d = await ask('Allow command?', lines.join('\n'));
      return { decision: d === 'allow' ? 'accept' : 'decline' };
    });

    rpc.onRequest('item/fileChange/requestApproval', async (raw) => {
      const p = raw as FileChangeRequestApprovalParams;
      if (policy.autoAcceptEdits) return { decision: 'accept' };
      const lines = [p.reason ?? '', p.grantRoot ? `write access under: ${p.grantRoot}` : ''].filter((l) => l.length > 0);
      const d = await ask('Allow file changes?', lines.join('\n') || 'Codex wants to apply a file change.');
      return { decision: d === 'allow' ? 'accept' : 'decline' };
    });

    // Consent to call our own `quadro` tools is implied by the user having made this pane a master/worker.
    // Anything else (other MCP servers, URL flows) is declined instead of hanging the turn.
    rpc.onRequest('mcpServer/elicitation/request', (raw) => {
      const p = raw as { serverName?: string; mode?: string };
      if (p.serverName === 'quadro' && p.mode !== 'url') return { action: 'accept', content: {}, _meta: null };
      return { action: 'decline', content: null, _meta: null };
    });
  }

  private onExit(child: ChildProcess, proc: SpawnedAgent, rpc: JsonRpcClient, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.session?.proc.child !== child) return;
    this.session = undefined;
    this.threadId = undefined;
    rpc.close(new Error('codex exited'));
    const tail = proc.stderrTail().trim();
    this.log.info('codex exited', { paneId: this.paneId, code, signal, stderrBytes: tail.length });
    if (!this.stopping && code !== 0) {
      this.emit({ type: 'error', message: `codex exited with code ${String(code ?? signal)}${tail ? `: ${tail.slice(-500)}` : ''}` });
    }
    this.emit({ type: 'status', status: 'exited', ...(code !== null && { detail: `code ${code}` }) });
  }

  private live(): { session: Session; threadId: string } {
    if (!this.session || !this.threadId) throw new Error('agent is not running');
    return { session: this.session, threadId: this.threadId };
  }

  async send(text: string, images?: ImageAttachment[]): Promise<void> {
    const { session, threadId } = this.live();
    this.emit({ type: 'status', status: 'working' });
    try {
      const r = await session.rpc.request<TurnStartResponse>('turn/start', {
        threadId,
        input: codexUserInput(text, images) as TurnStartParams['input'],
      });
      this.state.turnId ??= r.turn.id;
    } catch (e) {
      this.emit({ type: 'status', status: 'idle' });
      throw e;
    }
  }

  /** `turn/interrupt` (confirmed on codex 0.170.0); the server then completes the turn as `interrupted`. */
  async interrupt(): Promise<void> {
    const { session, threadId } = this.live();
    const turnId = this.state.turnId;
    if (!turnId) return;
    await session.rpc.request('turn/interrupt', { threadId, turnId }, 15_000);
  }

  /** Codex approvals arrive as server requests and go through `StartOptions.requestApproval`. */
  resolveApproval(): void {}

  async listModels(): Promise<string[]> {
    if (modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return modelsCache.models;
    let proc: SpawnedAgent | undefined;
    try {
      proc = this.spawn(['app-server'], process.cwd(), process.env);
      const rpc = this.connect(proc, () => {});
      proc.child.on('error', (e) => rpc.close(e));
      proc.child.once('exit', () => rpc.close(new Error('codex exited')));
      await rpc.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null }, 15_000);
      rpc.notify('initialized');
      const res = await rpc.request<ModelListResponse>('model/list', {}, 15_000);
      const models = res.data.filter((m) => !m.hidden).map((m) => m.model);
      if (models.length === 0) return CODEX_FALLBACK_MODELS;
      modelsCache = { at: Date.now(), models };
      return models;
    } catch (e) {
      this.log.warn('codex model/list failed', { err: e instanceof Error ? e.message : String(e) });
      return CODEX_FALLBACK_MODELS;
    } finally {
      const pid = proc?.child.pid;
      if (pid) await killTree(pid).catch(() => {});
    }
  }

  /** Account quota windows via a short-lived `codex app-server` (`account/rateLimits/read`). */
  async readRateLimits(): Promise<{ windows: UsageWindow[]; plan?: string } | undefined> {
    let proc: SpawnedAgent | undefined;
    try {
      proc = this.spawn(['app-server'], process.cwd(), process.env);
      const rpc = this.connect(proc, () => {});
      proc.child.on('error', (e) => rpc.close(e));
      proc.child.once('exit', () => rpc.close(new Error('codex exited')));
      await rpc.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null }, 15_000);
      rpc.notify('initialized');
      const res = await rpc.request<GetAccountRateLimitsResponse>('account/rateLimits/read', undefined, 15_000);
      const snapshot = res.rateLimitsByLimitId?.['codex'] ?? res.rateLimits;
      const r = codexUsageWindows(snapshot);
      return r.windows.length > 0 ? r : undefined;
    } catch (e) {
      this.log.warn('codex account/rateLimits/read failed', { err: e instanceof Error ? e.message : String(e) });
      return undefined;
    } finally {
      const pid = proc?.child.pid;
      if (pid) await killTree(pid).catch(() => {});
    }
  }

  /** Kills the process tree first, then lets stdin close (the reverse order can orphan children on Windows). */
  async stop(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.stopping = true;
    const { proc, rpc } = session;
    const pid = proc.child.pid;
    const exited = new Promise<void>((r) => proc.child.once('exit', () => r()));
    if (pid) await killTree(pid).catch((e: unknown) => this.log.warn('killTree failed', { err: String(e) }));
    rpc.close(new Error('codex stopped'));
    proc.child.stdin?.end();
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 3000))]);
  }
}
