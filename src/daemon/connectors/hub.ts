import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment, type StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Stream } from 'node:stream';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ToolInfoSchema, type Connector, type ConnectorRuntime, type ConnectorState, type ToolInfo } from '../../shared/connectors.js';
import { APP_VERSION } from '../../shared/version.js';
import type { Logger } from '../log.js';
import { killTree } from '../pty/killTree.js';
import type { ConnectorsRepo } from '../store/repos/connectorsRepo.js';
import { redact } from './redact.js';
import type { Vault } from './vault.js';

/** At most this many servers run at once (starting or ready). */
export const MAX_RUNNING = 6;
export const START_TIMEOUT_MS = 90_000;
export const SWEEP_INTERVAL_MS = 30_000;
/**
 * How long a closing server gets to exit before its tree is killed. The SDK sends SIGTERM to the root at 2 s,
 * which on Windows kills only the root (an `npx` tree would be orphaned), so the tree is killed before that.
 */
export const CLOSE_GRACE_MS = 1_500;
const STDERR_TAIL_BYTES = 4096;
const LIST_TOOLS_MAX_PAGES = 20;

export type HubErrorCode = 'CONNECTOR_BUSY' | 'CONNECTOR_FAILED' | 'CONNECTOR_TIMEOUT' | 'VAULT_UNAVAILABLE';

export class HubError extends Error {
  constructor(
    readonly code: HubErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type StopReason = 'idle' | 'limit' | 'edit' | 'pane' | 'project' | 'shutdown' | 'manual' | 'exited';

/**
 * Where a server runs. `key` decides sharing: `${connectorId}:${projectId}` (whole project),
 * `${connectorId}:pane:${paneId}` (one pane) or `test:${connectorId}` (the "Testar" button).
 */
export interface Scope {
  key: string;
  projectId?: string;
  paneId?: string;
  /** Folder of the project; used when the connector runs in the project folder. */
  cwd: string;
}

/** The scope of a pane's use of a connector (pure). */
export function scopeFor(c: Pick<Connector, 'id' | 'sharing'>, projectId: string, paneId: string, cwd: string): Scope {
  const key = c.sharing === 'pane' ? `${c.id}:pane:${paneId}` : `${c.id}:${projectId}`;
  return { key, projectId, paneId, cwd };
}

export type HubEvent =
  | { kind: 'connector.started'; connectorId: string; name: string; projectId?: string; paneId?: string; ms: number }
  | { kind: 'connector.stopped'; connectorId: string; name: string; projectId?: string; paneId?: string; reason: StopReason }
  | { kind: 'connector.failed'; connectorId: string; name: string; projectId?: string; paneId?: string; reason: string };


/** A transport the hub can start; the stdio one in production, an in-memory one in tests. */
export type SpawnedTransport = Transport & { readonly pid?: number | null; readonly stderr?: Stream | null };
export type SpawnTransport = (params: StdioServerParameters) => SpawnedTransport;

export interface HubDeps {
  repo: ConnectorsRepo;
  vault: Vault;
  log: Logger;
  events?: (e: HubEvent) => void;
  /** Called after any change of {@link ConnectorHub.states}. */
  onState?: (states: ConnectorRuntime[]) => void;
  now?: () => number;
  spawnTransport?: SpawnTransport;
  killTree?: (pid: number) => Promise<void>;
  isAlive?: (pid: number) => boolean;
}

interface RunningServer {
  connectorId: string;
  name: string;
  key: string;
  projectId?: string;
  sharing: Connector['sharing'];
  idleMinutes: number;
  state: 'starting' | 'ready';
  client?: Client;
  transport?: SpawnedTransport;
  pid?: number;
  secrets: string[];
  stderrTail: string;
  lastUsed: number;
  inFlight: number;
  panes: Set<string>;
  ready: Promise<RunningServer>;
  stopping: boolean;
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Owner of the connector servers (0.11, K3): starts an MCP server on its first use, shares it by project
 * (or keeps one per pane), stops it when idle, caps how many run at once and stops everything on shutdown.
 * Decrypted secrets live only in the running server's object and are dropped when it stops.
 */
export class ConnectorHub {
  private readonly servers = new Map<string, RunningServer>();
  /** Last start failure per connector (cleared by a good start). */
  private readonly failures = new Map<string, { error: string; key: string; projectId?: string; at: number }>();
  private timer: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(private readonly d: HubDeps) {
    this.now = d.now ?? Date.now;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }

  // ---- use -----------------------------------------------------------------

  /** The running server of `scope`, starting it if needed. Simultaneous calls share one start. */
  async ensure(connector: Connector, scope: Scope): Promise<RunningServer> {
    // Checked again after each eviction: another call may have started this server or taken the slot meanwhile.
    for (;;) {
      const joined = this.join(scope);
      if (joined) return joined;
      if (this.running().length < MAX_RUNNING) break;
      await this.evictOne();
    }
    const srv: RunningServer = {
      connectorId: connector.id,
      name: connector.name,
      key: scope.key,
      ...(scope.projectId !== undefined && { projectId: scope.projectId }),
      sharing: connector.sharing,
      idleMinutes: connector.idleMinutes,
      state: 'starting',
      secrets: [],
      stderrTail: '',
      lastUsed: this.now(),
      inFlight: 0,
      panes: new Set(scope.paneId ? [scope.paneId] : []),
      ready: Promise.resolve(undefined as unknown as RunningServer),
      stopping: false,
    };
    srv.ready = this.boot(srv, connector, scope);
    this.servers.set(scope.key, srv);
    this.emitState();
    return srv.ready;
  }

  private join(scope: Scope): Promise<RunningServer> | undefined {
    const cur = this.servers.get(scope.key);
    if (!cur || cur.stopping) return undefined;
    if (scope.paneId) cur.panes.add(scope.paneId);
    return cur.ready;
  }

  /** The connector's tools: the cache when there is one, otherwise starts the server to list them. */
  async listTools(connector: Connector, scope: Scope): Promise<ToolInfo[]> {
    if (connector.toolsCache) return connector.toolsCache;
    await this.ensure(connector, scope);
    return this.d.repo.get(connector.id)?.toolsCache ?? [];
  }

  /** Calls a tool. Timeouts and a server that dies mid-call become {@link HubError}s. */
  async call(connector: Connector, scope: Scope, tool: string, args: Record<string, unknown>, timeoutSec: number = connector.callTimeoutSec): Promise<CallToolResult> {
    const srv = await this.ensure(connector, scope);
    srv.inFlight++;
    srv.lastUsed = this.now();
    try {
      const res = await srv.client!.callTool({ name: tool, arguments: args }, undefined, { timeout: timeoutSec * 1000 });
      return res as CallToolResult;
    } catch (e) {
      if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) {
        throw new HubError('CONNECTOR_TIMEOUT', `the tool took longer than ${timeoutSec} s`);
      }
      if (e instanceof McpError && e.code === ErrorCode.ConnectionClosed) {
        throw new HubError('CONNECTOR_FAILED', 'the connector stopped during the call');
      }
      // A JSON-RPC error from the server (bad arguments, unknown tool...) is the server's answer.
      if (e instanceof McpError) throw new HubError('CONNECTOR_FAILED', redact(e.message, srv.secrets));
      throw new HubError('CONNECTOR_FAILED', redact(errText(e), srv.secrets));
    } finally {
      srv.inFlight--;
      srv.lastUsed = this.now();
    }
  }

  /** Decrypted secrets of a running server (to mask them in its output); empty when it is not running. */
  secretsOf(key: string): string[] {
    return this.servers.get(key)?.secrets ?? [];
  }

  /** Last lines the server wrote to stderr, with its secrets masked. */
  stderrOf(key: string): string {
    const s = this.servers.get(key);
    return s ? redact(s.stderrTail, s.secrets) : '';
  }

  // ---- stop ------------------------------------------------------------------

  async stop(key: string, reason: StopReason = 'manual'): Promise<void> {
    const srv = this.servers.get(key);
    if (!srv || srv.stopping) return;
    srv.stopping = true;
    this.servers.delete(key);
    this.emitState();
    await this.shutdownServer(srv);
    srv.secrets = [];
    this.emit({ kind: 'connector.stopped', connectorId: srv.connectorId, name: srv.name, ...(srv.projectId !== undefined && { projectId: srv.projectId }), reason });
  }

  /** Every server of a connector (its command, args, env or a secret changed, or it was deleted). */
  async stopConnector(connectorId: string, reason: StopReason = 'edit'): Promise<void> {
    this.failures.delete(connectorId);
    await Promise.all([...this.servers.values()].filter((s) => s.connectorId === connectorId).map((s) => this.stop(s.key, reason)));
    this.emitState();
  }

  /** A pane closed: its own servers stop; shared servers just forget it. */
  async stopPane(paneId: string): Promise<void> {
    const own: string[] = [];
    for (const s of this.servers.values()) {
      if (!s.panes.delete(paneId)) continue;
      if (s.sharing === 'pane') own.push(s.key);
    }
    await Promise.all(own.map((k) => this.stop(k, 'pane')));
    this.emitState();
  }

  async stopProject(projectId: string): Promise<void> {
    await Promise.all([...this.servers.values()].filter((s) => s.projectId === projectId).map((s) => this.stop(s.key, 'project')));
  }

  async stopAll(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([...this.servers.keys()].map((k) => this.stop(k, 'shutdown')));
  }

  /** Stops the servers idle for longer than their connector allows. Runs every 30 s. */
  async sweep(): Promise<void> {
    const now = this.now();
    const idle = [...this.servers.values()].filter((s) => s.state === 'ready' && s.inFlight === 0 && now - s.lastUsed >= s.idleMinutes * 60_000);
    await Promise.all(idle.map((s) => this.stop(s.key, 'idle')));
  }

  // ---- state -----------------------------------------------------------------

  states(): ConnectorRuntime[] {
    const out: ConnectorRuntime[] = [...this.servers.values()].map((s) => ({
      connectorId: s.connectorId,
      key: s.key,
      ...(s.projectId !== undefined && { projectId: s.projectId }),
      state: s.state,
      ...(s.pid !== undefined && { pid: s.pid }),
      panes: s.panes.size,
      inFlight: s.inFlight,
      lastUsed: s.lastUsed,
    }));
    for (const [connectorId, f] of this.failures) {
      if (out.some((r) => r.connectorId === connectorId)) continue;
      out.push({ connectorId, key: f.key, ...(f.projectId !== undefined && { projectId: f.projectId }), state: 'failed', panes: 0, inFlight: 0, lastUsed: f.at, lastError: f.error });
    }
    return out;
  }

  /** Summary for one connector: ready wins over starting, starting over failed, otherwise stopped. */
  stateOf(connectorId: string): { state: ConnectorState; panes: number; lastError?: string } {
    const mine = this.states().filter((r) => r.connectorId === connectorId);
    const panes = mine.reduce((n, r) => n + r.panes, 0);
    const failed = mine.find((r) => r.state === 'failed');
    const state: ConnectorState = mine.some((r) => r.state === 'ready') ? 'ready' : mine.some((r) => r.state === 'starting') ? 'starting' : failed ? 'failed' : 'stopped';
    return { state, panes, ...(failed?.lastError !== undefined && { lastError: failed.lastError }) };
  }

  // ---- internals -------------------------------------------------------------

  /** Frees a slot for a new server: the least recently used idle one stops; all busy → CONNECTOR_BUSY. */
  private running(): RunningServer[] {
    return [...this.servers.values()].filter((s) => !s.stopping);
  }

  private async evictOne(): Promise<void> {
    const victim = this.running().filter((s) => s.state === 'ready' && s.inFlight === 0).sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if (!victim) throw new HubError('CONNECTOR_BUSY', `${MAX_RUNNING} connectors are already running and busy; try again in a moment`);
    await this.stop(victim.key, 'limit');
  }

  private async boot(srv: RunningServer, connector: Connector, scope: Scope): Promise<RunningServer> {
    const started = this.now();
    try {
      srv.secrets = await this.decryptSecrets(connector);
      const env: Record<string, string> = { ...getDefaultEnvironment(), ...connector.env };
      const names = connector.secretNames;
      srv.secrets.forEach((v, i) => {
        const name = names[i];
        if (name !== undefined) env[name] = v;
      });
      const cwd = connector.cwd === 'fixed' && connector.fixedCwd ? connector.fixedCwd : scope.cwd;
      const params: StdioServerParameters = { command: connector.command, args: connector.args, env, cwd, stderr: 'pipe' };
      const transport = (this.d.spawnTransport ?? ((p) => new StdioClientTransport(p)))(params);
      srv.transport = transport;
      transport.stderr?.on('data', (chunk: Buffer | string) => {
        srv.stderrTail = (srv.stderrTail + chunk.toString()).slice(-STDERR_TAIL_BYTES);
      });
      // Elicitation, sampling and roots are not declared: a server that asks gets "method not found" (a decline).
      const client = new Client({ name: 'quadro', version: APP_VERSION }, { capabilities: {} });
      srv.client = client;
      client.onclose = () => void this.onExited(srv);
      await withTimeout(client.connect(transport, { timeout: START_TIMEOUT_MS }), START_TIMEOUT_MS, 'the connector did not answer in 90 s');
      if (typeof transport.pid === 'number') srv.pid = transport.pid;
      const tools = await this.fetchTools(client);
      this.d.repo.setToolsCache(connector.id, tools, this.now());
      if (srv.stopping) throw new Error('stopped while starting');
      srv.state = 'ready';
      srv.lastUsed = this.now();
      this.failures.delete(connector.id);
      const ms = this.now() - started;
      this.d.log.info('connector started', { name: connector.name, key: srv.key, ms, tools: tools.length });
      this.emit({ kind: 'connector.started', connectorId: srv.connectorId, name: srv.name, ...scopeIds(scope), ms });
      this.emitState();
      return srv;
    } catch (e) {
      const vaultFailed = (e as { code?: string }).code === 'VAULT_UNAVAILABLE';
      const tail = redact(srv.stderrTail, srv.secrets).trim().split(/\r?\n/).slice(-3).join(' | ');
      const reason = redact(errText(e), srv.secrets) + (tail ? ` — ${tail}` : '');
      const short = reason.length > 300 ? `${reason.slice(0, 300)}…` : reason;
      const wasStopping = srv.stopping;
      srv.stopping = true;
      if (this.servers.get(srv.key) === srv) this.servers.delete(srv.key);
      await this.shutdownServer(srv);
      srv.secrets = [];
      if (!wasStopping) {
        this.failures.set(connector.id, { error: short, key: srv.key, ...(srv.projectId !== undefined && { projectId: srv.projectId }), at: this.now() });
        this.d.log.warn('connector failed to start', { name: connector.name, key: srv.key });
        this.emit({ kind: 'connector.failed', connectorId: srv.connectorId, name: srv.name, ...scopeIds(scope), reason: short });
      }
      this.emitState();
      if (vaultFailed) throw new HubError('VAULT_UNAVAILABLE', 'could not open the vault to read this connector\'s secrets');
      throw new HubError('CONNECTOR_FAILED', `the connector "${connector.name}" did not start: ${short}`);
    }
  }

  private async decryptSecrets(c: Connector): Promise<string[]> {
    if (c.secretNames.length === 0) return [];
    const byName = new Map(this.d.repo.secrets.ciphers(c.id).map((r) => [r.name, r.cipher] as const));
    const present = c.secretNames.filter((n) => byName.has(n));
    const missing = c.secretNames.filter((n) => !byName.has(n));
    if (missing.length > 0) this.d.log.warn('connector secrets not set', { name: c.name, missing });
    const values = present.length > 0 ? await this.d.vault.unprotect(present.map((n) => byName.get(n)!)) : [];
    // Keep the order of `secretNames`; a missing one stays unset in the environment.
    const out: string[] = [];
    for (const n of c.secretNames) {
      const i = present.indexOf(n);
      out.push(i >= 0 ? (values[i] as string) : '');
    }
    return out;
  }

  private async fetchTools(client: Client): Promise<ToolInfo[]> {
    const tools: ToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < LIST_TOOLS_MAX_PAGES; page++) {
      const res = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
      for (const t of res.tools) {
        const parsed = ToolInfoSchema.safeParse(t);
        if (parsed.success) tools.push(parsed.data);
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  /** The server exited on its own (crash, or it closed stdout). */
  private async onExited(srv: RunningServer): Promise<void> {
    if (srv.stopping || this.servers.get(srv.key) !== srv || srv.state !== 'ready') return;
    srv.stopping = true;
    this.servers.delete(srv.key);
    srv.secrets = [];
    this.d.log.warn('connector exited', { name: srv.name, key: srv.key });
    this.emit({ kind: 'connector.stopped', connectorId: srv.connectorId, name: srv.name, ...(srv.projectId !== undefined && { projectId: srv.projectId }), reason: 'exited' });
    this.emitState();
  }

  private async shutdownServer(srv: RunningServer): Promise<void> {
    const pid = srv.transport?.pid ?? srv.pid;
    const closing = srv.client ? srv.client.close().catch(() => undefined) : srv.transport?.close().catch(() => undefined);
    if (pid === undefined || pid === null) {
      await closing;
      return;
    }
    const isAlive = this.d.isAlive ?? defaultIsAlive;
    const deadline = Date.now() + CLOSE_GRACE_MS;
    while (isAlive(pid) && Date.now() < deadline) await sleep(100);
    if (isAlive(pid)) {
      await (this.d.killTree ?? killTree)(pid).catch((e: unknown) => this.d.log.warn('connector kill failed', { pid, err: errText(e) }));
    }
    await closing;
  }

  private emit(e: HubEvent): void {
    try {
      this.d.events?.(e);
    } catch (err) {
      this.d.log.warn('connector event failed', { kind: e.kind, err: errText(err) });
    }
  }

  private emitState(): void {
    if (!this.d.onState) return;
    try {
      this.d.onState(this.states());
    } catch (err) {
      this.d.log.warn('connector state broadcast failed', { err: errText(err) });
    }
  }
}

function scopeIds(scope: Scope): { projectId?: string; paneId?: string } {
  return { ...(scope.projectId !== undefined && { projectId: scope.projectId }), ...(scope.paneId !== undefined && { paneId: scope.paneId }) };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}
