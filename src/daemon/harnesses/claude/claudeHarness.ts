import type { ChildProcess } from 'node:child_process';
import type { ImageAttachment } from '../../../shared/images.js';
import { claudeUserContent } from '../images.js';
import { killTree } from '../../pty/killTree.js';
import { nullLogger, type Logger } from '../../log.js';
import { resolveAgentCommand, spawnAgentCommand, type SpawnedAgent } from '../exe.js';
import { NdjsonReader } from '../ndjson.js';
import type { AgentEvent, Harness, StartOptions } from '../types.js';
import { buildClaudeArgs, removeMcpConfig, writeMcpConfig } from './claudeArgs.js';
import { mapClaudeLine, newClaudeState, type ClaudeState } from './claudeEvents.js';

export interface ClaudeHarnessDeps {
  log?: Logger;
  /** Value of the `agent.claude.path` setting. */
  exeSetting?: string | undefined;
  /** Overrides exe resolution (tests use `node fake-claude.mjs`). */
  spawnOverride?: (args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => SpawnedAgent;
}

export class ClaudeHarness implements Harness {
  readonly kind = 'claude' as const;
  private proc: SpawnedAgent | undefined;
  private emit: (e: AgentEvent) => void = () => {};
  private state: ClaudeState = newClaudeState();
  private paneId = '';
  private stopping = false;
  private readonly log: Logger;

  constructor(private readonly deps: ClaudeHarnessDeps = {}) {
    this.log = deps.log ?? nullLogger;
  }

  async start(opts: StartOptions, emit: (e: AgentEvent) => void): Promise<void> {
    if (this.proc) throw new Error('agent already started');
    this.emit = emit;
    this.paneId = opts.paneId;
    this.state = newClaudeState();
    this.stopping = false;
    emit({ type: 'status', status: 'starting' });

    const cfg = writeMcpConfig(opts.paneId, opts.mcp);
    const args = buildClaudeArgs(opts, cfg);
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.mcp.env, MCP_TOOL_TIMEOUT: '86400000' };
    let proc: SpawnedAgent;
    try {
      proc = this.deps.spawnOverride
        ? this.deps.spawnOverride(args, { cwd: opts.cwd, env })
        : spawnAgentCommand(resolveAgentCommand('claude', { setting: this.deps.exeSetting }), args, { cwd: opts.cwd, env });
    } catch (e) {
      removeMcpConfig(opts.paneId);
      throw e;
    }
    this.proc = proc;
    const child = proc.child;

    child.stdin?.on('error', (e) => this.log.warn('claude stdin error', { paneId: opts.paneId, err: e.message }));
    child.on('error', (e) => {
      this.log.error('claude spawn error', { paneId: opts.paneId, err: e.message });
      emit({ type: 'error', message: `failed to run claude: ${e.message}` });
    });
    if (child.stdout) {
      NdjsonReader(
        child.stdout,
        (obj) => {
          for (const ev of mapClaudeLine(obj, this.state)) emit(ev);
        },
        (junk) => this.log.warn('claude non-json line', { paneId: opts.paneId, bytes: junk.length }),
      );
    }
    child.once('exit', (code, signal) => this.onExit(child, proc, code, signal));

    // The CLI in stream-json mode is idle until the first user message.
    emit({ type: 'status', status: 'idle' });
  }

  private onExit(child: ChildProcess, proc: SpawnedAgent, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.proc?.child !== child) return;
    this.proc = undefined;
    removeMcpConfig(this.paneId);
    const tail = proc.stderrTail().trim();
    this.log.info('claude exited', { paneId: this.paneId, code, signal, stderrBytes: tail.length });
    if (!this.stopping && code !== 0) {
      this.emit({ type: 'error', message: `claude exited with code ${String(code ?? signal)}${tail ? `: ${tail.slice(-500)}` : ''}` });
    }
    this.emit({ type: 'status', status: 'exited', ...(code !== null && { detail: `code ${code}` }) });
  }

  private writeLine(obj: unknown): void {
    const stdin = this.proc?.child.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) throw new Error('agent is not running');
    stdin.write(`${JSON.stringify(obj)}\n`);
  }

  async send(text: string, images?: ImageAttachment[]): Promise<void> {
    this.writeLine({ type: 'user', message: { role: 'user', content: claudeUserContent(text, images) } });
    this.emit({ type: 'status', status: 'working' });
  }

  /** `control_request` interrupt (confirmed on claude 2.1.327); the CLI then ends the turn with an aborted `result`. */
  async interrupt(): Promise<void> {
    this.writeLine({
      type: 'control_request',
      request_id: `int_${Date.now().toString(36)}`,
      request: { subtype: 'interrupt' },
    });
  }

  /** Claude approvals go through the `quadro` MCP tool and are owned by the AgentManager. */
  resolveApproval(): void {}

  async listModels(): Promise<string[]> {
    return ['opus', 'sonnet', 'haiku'];
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    this.stopping = true;
    const pid = proc.child.pid;
    const exited = new Promise<void>((r) => proc.child.once('exit', () => r()));
    if (pid) await killTree(pid).catch((e: unknown) => this.log.warn('killTree failed', { err: String(e) }));
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 3000))]);
  }
}
