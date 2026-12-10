import { execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ImageAttachment } from '../../../shared/images.js';
import { acpPrompt, imageExtension } from '../images.js';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientConnection, type McpServer, type RequestPermissionRequest, type RequestPermissionResponse } from '@agentclientprotocol/sdk';
import { killTree } from '../../pty/killTree.js';
import { nullLogger, type Logger } from '../../log.js';
import { resolveAgentCommand, spawnAgentCommand, type SpawnedAgent } from '../exe.js';
import type { AgentEvent, Harness, StartOptions } from '../types.js';
import { assessCommandRisk } from '../riskyCommand.js';
import { matchesProtected, relativeToCwd } from '../../rules/matchProtected.js';
import { finishAgyTurn, flushText, mapAgyUpdate, newAgyState, parseAgyModels, type AgyState } from './mapUpdates.js';

type SpawnFn = (args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => SpawnedAgent;

export interface AgyHarnessDeps {
  log?: Logger;
  /** Value of the `agent.agy.path` setting. */
  exeSetting?: string | undefined;
  /** Overrides exe resolution (tests use `node fake-agy.mjs`). */
  spawnOverride?: SpawnFn;
}

const INIT_TIMEOUT_MS = 30_000;
const SESSION_TIMEOUT_MS = 60_000;
const MODELS_TTL_MS = 10 * 60_000;
const DETAIL_CAP = 4096;

let modelsCache: { at: number; models: string[] } | undefined;

function cap(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

export function buildAgyArgs(permissionMode: StartOptions['permissionMode']): string[] {
  return ['acp', '--disable-telemetry', ...(permissionMode === 'bypass' ? ['--dangerously-skip-permissions'] : [])];
}

/** ACP session mode matching the Quadro permission mode (bypass uses the CLI flag instead). */
export function agyModeId(permissionMode: StartOptions['permissionMode']): string | undefined {
  return permissionMode === 'acceptEdits' ? 'accept-edits' : permissionMode === 'ask' || permissionMode === 'auto' ? 'default' : undefined;
}

/** Picks the permission option that matches the decision; `undefined` means cancel. */
export function pickPermissionOption(options: RequestPermissionRequest['options'], decision: 'allow' | 'deny'): string | undefined {
  const kinds = decision === 'allow' ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  for (const k of kinds) {
    const o = options.find((x) => x.kind === k);
    if (o) return o.optionId;
  }
  return undefined;
}

/** agy names our MCP tools `mcp_quadro_<tool>`; they never need the user's OK (the pane role limits them). */
export function isQuadroTool(t: RequestPermissionRequest['toolCall']): boolean {
  const name = (t as { name?: unknown }).name;
  const s = typeof name === 'string' ? name : (t.title ?? '');
  return /^(Run )?mcp_quadro_[a-z_]+$/.test(s.trim());
}

/** `auto` mode: allow anything whose title/input does not look destructive (agy has no risk classifier of its own). */
export function autoAllows(p: RequestPermissionRequest, mode: StartOptions['permissionMode']): boolean {
  if (mode !== 'auto') return false;
  const t = p.toolCall;
  let text = `${t.title ?? ''}\n`;
  try {
    text += JSON.stringify(t.rawInput ?? '');
  } catch {
    return false;
  }
  return !assessCommandRisk(text).risky;
}

/** The protected group an edit request touches, with the cwd-relative path (undefined for anything else). */
export function protectedHit(
  p: RequestPermissionRequest,
  opts: Pick<StartOptions, 'cwd' | 'protectedPaths'>,
): { rule: string; path: string } | undefined {
  const groups = opts.protectedPaths ?? [];
  if (groups.length === 0) return undefined;
  const t = p.toolCall as { kind?: unknown; locations?: unknown; rawInput?: unknown };
  const candidates: string[] = [];
  if (Array.isArray(t.locations)) {
    for (const l of t.locations) {
      const path = (l as { path?: unknown } | null)?.path;
      if (typeof path === 'string') candidates.push(path);
    }
  }
  if (t.rawInput && typeof t.rawInput === 'object') {
    const r = t.rawInput as Record<string, unknown>;
    for (const k of ['path', 'file_path', 'filePath', 'target_file', 'TargetFile', 'AbsolutePath']) {
      if (typeof r[k] === 'string') candidates.push(r[k]);
    }
  }
  if (t.kind !== 'edit' && candidates.length === 0) return undefined;
  if (t.kind !== 'edit' && t.kind !== 'delete' && t.kind !== 'move') return undefined;
  for (const c of candidates) {
    const rel = relativeToCwd(opts.cwd, c);
    const hit = rel === undefined ? undefined : matchesProtected(rel, groups);
    if (hit && rel !== undefined) return { rule: hit.name, path: rel };
  }
  return undefined;
}

function permissionDetail(p: RequestPermissionRequest): { title: string; detail: string } {
  const t = p.toolCall;
  const title = `Allow ${t.name ?? t.kind ?? 'tool'}?`;
  const lines: string[] = [];
  if (t.title) lines.push(t.title);
  if (t.rawInput !== undefined && t.rawInput !== null) {
    try {
      lines.push(JSON.stringify(t.rawInput, null, 2));
    } catch {
      /* unserializable input: the title is enough */
    }
  }
  return { title, detail: cap(lines.join('\n'), DETAIL_CAP) };
}

/** Fallback for agents without image support: the image becomes a temp file the agent can open. */
function saveAttachment(i: ImageAttachment): string {
  const dir = join(tmpdir(), 'quadro-attachments');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${randomUUID()}.${imageExtension(i.mediaType)}`);
  writeFileSync(file, Buffer.from(i.data, 'base64'));
  return file;
}

interface Session {
  proc: SpawnedAgent;
  conn: ClientConnection;
  sessionId: string;
}

export class AgyHarness implements Harness {
  readonly kind = 'agy' as const;
  private session: Session | undefined;
  private emit: (e: AgentEvent) => void = () => {};
  private state: AgyState = newAgyState();
  private paneId = '';
  private stopping = false;
  /** While `session/load` replays history, updates must not reach the transcript. */
  private replaying = false;
  private turnActive = false;
  /** `agentCapabilities.promptCapabilities.image` from `initialize`. */
  private imagesSupported = false;
  private pendingPrefix: string | undefined;
  /** Protected rules the user allowed in this session. */
  private readonly releasedRules = new Set<string>();
  private readonly log: Logger;

  constructor(private readonly deps: AgyHarnessDeps = {}) {
    this.log = deps.log ?? nullLogger;
  }

  private spawn(args: string[], cwd: string, env: NodeJS.ProcessEnv): SpawnedAgent {
    return this.deps.spawnOverride
      ? this.deps.spawnOverride(args, { cwd, env })
      : spawnAgentCommand(resolveAgentCommand('agy', { setting: this.deps.exeSetting }), args, { cwd, env });
  }

  async start(opts: StartOptions, emit: (e: AgentEvent) => void): Promise<void> {
    if (this.session) throw new Error('agent already started');
    if (opts.readOnly) throw new Error('antigravity cannot run read-only workers');
    this.emit = emit;
    this.paneId = opts.paneId;
    this.state = newAgyState();
    this.stopping = false;
    this.turnActive = false;
    this.pendingPrefix = undefined;
    emit({ type: 'status', status: 'starting' });

    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.mcp.env };
    const proc = this.spawn(buildAgyArgs(opts.permissionMode), opts.cwd, env);
    const child = proc.child;
    if (!child.stdin || !child.stdout) throw new Error('agy started without stdio pipes');
    child.stdin.on('error', (e) => this.log.warn('agy stdin error', { paneId: opts.paneId, err: e.message }));

    const stream = ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);
    // fs/* and terminal/* are not registered (and the capabilities are off): the agent uses its own tools.
    const conn = client({ name: 'quadro' })
      .onNotification(methods.client.session.update, (ctx) => {
        if (this.replaying || ctx.params.sessionId !== this.session?.sessionId) return;
        for (const ev of mapAgyUpdate(ctx.params.update, this.state)) this.emit(ev);
      })
      .onRequest(methods.client.session.requestPermission, (ctx) => this.onPermission(ctx.params, opts))
      .connect(stream);
    this.session = { proc, conn, sessionId: '' };

    child.on('error', (e) => {
      this.log.error('agy spawn error', { paneId: opts.paneId, err: e.message });
      emit({ type: 'error', message: `failed to run agy: ${e.message}` });
      conn.close(e);
    });
    child.once('exit', (code, signal) => this.onExit(child, proc, conn, code, signal));

    try {
      const init = await conn.agent.request(
        methods.agent.initialize,
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'quadro', title: 'Quadro', version: '0.1.0' },
        },
        { cancellationSignal: AbortSignal.timeout(INIT_TIMEOUT_MS), stopWaitingOnCancel: true },
      );
      this.imagesSupported = init.agentCapabilities?.promptCapabilities?.image === true;
      const mcpServers: McpServer[] = [
        {
          name: 'quadro',
          command: opts.mcp.command,
          args: opts.mcp.args,
          env: Object.entries(opts.mcp.env).map(([name, value]) => ({ name, value })),
        },
      ];
      const sig = { cancellationSignal: AbortSignal.timeout(SESSION_TIMEOUT_MS), stopWaitingOnCancel: true };
      let sessionId: string;
      if (opts.resumeSessionId) {
        if (!init.agentCapabilities?.loadSession) throw new Error('this agy version cannot resume sessions (no loadSession)');
        this.replaying = true;
        try {
          await conn.agent.request(methods.agent.session.load, { sessionId: opts.resumeSessionId, cwd: opts.cwd, mcpServers }, sig);
          // Let queued replay notifications drain before live updates are accepted again.
          await new Promise<void>((r) => setImmediate(r));
        } finally {
          this.replaying = false;
        }
        sessionId = opts.resumeSessionId;
      } else {
        const r = await conn.agent.request(methods.agent.session.new, { cwd: opts.cwd, mcpServers }, sig);
        sessionId = r.sessionId;
        if ((opts.role === 'master' || opts.role === 'coordinator') && opts.systemPrompt) this.pendingPrefix = opts.systemPrompt;
      }
      this.session.sessionId = sessionId;

      const modeId = agyModeId(opts.permissionMode);
      if (modeId) await this.tryRequest(() => conn.agent.request(methods.agent.session.setMode, { sessionId, modeId }), 'session/set_mode');
      if (opts.model) {
        const model = opts.model;
        const ok = await this.tryRequest(
          () => conn.agent.request<unknown>('session/set_model', { sessionId, modelId: model }),
          'session/set_model',
        );
        if (!ok) emit({ type: 'error', message: `could not select model ${model}; using the agent default` });
      }
      emit({ type: 'session', sessionId, ...(opts.model !== undefined && { model: opts.model }) });
    } catch (e) {
      await this.stop().catch(() => {});
      throw e;
    }
    emit({ type: 'status', status: 'idle' });
  }

  private async tryRequest(fn: () => Promise<unknown>, what: string): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (e) {
      this.log.warn(`agy ${what} failed`, { paneId: this.paneId, err: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  private async onPermission(p: RequestPermissionRequest, opts: StartOptions): Promise<RequestPermissionResponse> {
    const hit = protectedHit(p, { cwd: opts.cwd, protectedPaths: (opts.protectedPaths ?? []).filter((g) => !this.releasedRules.has(g.name)) });
    if (hit && opts.requestApproval) {
      this.emit({ type: 'guard.block', rule: hit.rule, path: hit.path });
      const answer = await opts.requestApproval({ title: `Bloqueado pela regra ${hit.rule}. Liberar?`, detail: cap(`Edição em caminho protegido: ${hit.path}`, DETAIL_CAP) });
      if (answer === 'allow') {
        this.releasedRules.add(hit.rule);
        this.emit({ type: 'guard.block', rule: hit.rule, path: hit.path, released: true });
      }
      const id = pickPermissionOption(p.options, answer);
      return id === undefined ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId: id } };
    }
    const decision = isQuadroTool(p.toolCall) || autoAllows(p, opts.permissionMode) ? 'allow' : opts.requestApproval ? await opts.requestApproval(permissionDetail(p)) : 'deny';
    const optionId = pickPermissionOption(p.options, decision);
    return optionId === undefined ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId } };
  }

  private onExit(child: ChildProcess, proc: SpawnedAgent, conn: ClientConnection, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.session?.proc.child !== child) return;
    this.session = undefined;
    this.turnActive = false;
    conn.close(new Error('agy exited'));
    const tail = proc.stderrTail().trim();
    this.log.info('agy exited', { paneId: this.paneId, code, signal, stderrBytes: tail.length });
    if (!this.stopping && code !== 0) {
      this.emit({ type: 'error', message: `agy exited with code ${String(code ?? signal)}${tail ? `: ${tail.slice(-500)}` : ''}` });
    }
    this.emit({ type: 'status', status: 'exited', ...(code !== null && { detail: `code ${code}` }) });
  }

  private live(): Session {
    if (!this.session || !this.session.sessionId) throw new Error('agent is not running');
    return this.session;
  }

  async send(text: string, images: ImageAttachment[] = []): Promise<void> {
    const session = this.live();
    if (this.turnActive) throw new Error('a turn is already in progress');
    const prefix = this.pendingPrefix;
    this.pendingPrefix = undefined;
    const body = prefix ? `${prefix}\n\n---\n\n${text}` : text;
    this.turnActive = true;
    this.emit({ type: 'status', status: 'working' });
    session.conn.agent
      .request(methods.agent.session.prompt, { sessionId: session.sessionId, prompt: acpPrompt(body, images, this.imagesSupported, saveAttachment) as never })
      .then(
        (res) => {
          if (this.session !== session) return;
          this.turnActive = false;
          for (const ev of finishAgyTurn(this.state, res.stopReason, (res as { usage?: unknown }).usage)) this.emit(ev);
        },
        (e: unknown) => {
          if (this.session !== session) return;
          this.turnActive = false;
          const message = e instanceof Error ? e.message : String(e);
          for (const ev of flushText(this.state)) this.emit(ev);
          this.emit({ type: 'error', message: `prompt failed: ${message}` });
          for (const ev of finishAgyTurn(this.state, 'cancelled')) this.emit(ev.type === 'turn.end' ? { ...ev, reason: 'error' } : ev);
        },
      );
  }

  /** `session/cancel`; the pending `session/prompt` then resolves with `cancelled`. */
  async interrupt(): Promise<void> {
    const session = this.live();
    if (!this.turnActive) return;
    await session.conn.agent.notify(methods.agent.session.cancel, { sessionId: session.sessionId });
  }

  /** agy approvals arrive as `session/request_permission` and go through `StartOptions.requestApproval`. */
  resolveApproval(): void {}

  async listModels(): Promise<string[]> {
    if (modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return modelsCache.models;
    try {
      const cmd = resolveAgentCommand('agy', { setting: this.deps.exeSetting });
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile(cmd.exe, [...cmd.prefixArgs, 'models'], { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 1 << 20 }, (err, out) =>
          err ? reject(err) : resolve(out),
        );
      });
      const models = parseAgyModels(stdout);
      if (models.length > 0) {
        modelsCache = { at: Date.now(), models };
        return models;
      }
    } catch (e) {
      this.log.warn('agy models failed', { err: e instanceof Error ? e.message : String(e) });
    }
    return [];
  }

  /** Kills the process tree first, then lets stdin close. */
  async stop(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.stopping = true;
    const { proc, conn } = session;
    const pid = proc.child.pid;
    const exited = new Promise<void>((r) => proc.child.once('exit', () => r()));
    if (pid) await killTree(pid).catch((e: unknown) => this.log.warn('killTree failed', { err: String(e) }));
    conn.close(new Error('agy stopped'));
    proc.child.stdin?.end();
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 3000))]);
  }
}
