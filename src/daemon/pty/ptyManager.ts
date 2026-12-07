import * as pty from 'node-pty';
import { WAIT_MAX_MS } from '../../shared/limits.js';
import type { Logger } from '../log.js';
import { killTree } from './killTree.js';
import { TerminalMirror, type ReadResult } from './mirror.js';

const COALESCE_MS = 16;
const PATTERN_TAIL_CHARS = 8192;
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
// CSI sequences, OSC sequences (BEL or ST terminated) and two-char escapes.
const ANSI_RE = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|[@-Z\\\\-_])`, 'g');

export interface OpenOptions {
  paneId: string;
  /** Executable to run (already resolved). */
  shell: string;
  args?: string[];
  cwd: string;
  cols: number;
  rows: number;
  /** Typed into the shell (followed by Enter) after its first output. */
  command?: string;
  env?: Record<string, string>;
}

export interface TerminalHandle {
  paneId: string;
  pid: number;
  cols: number;
  rows: number;
}

export interface AttachInfo {
  snapshot: string;
  cols: number;
  rows: number;
  alive: boolean;
}

export interface PtyEvents {
  onOutput(paneId: string, data: string): void;
  onExit(paneId: string, code: number): void;
}

interface Watcher {
  re: RegExp;
  tail: string;
  resolve: (m: string) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

interface Session {
  paneId: string;
  proc: pty.IPty;
  mirror: TerminalMirror;
  alive: boolean;
  pending: string;
  flushTimer: NodeJS.Timeout | undefined;
  command: string | undefined;
  watchers: Set<Watcher>;
  /** Serializes mirror writes so snapshots never see half-parsed data. */
  mirrorQueue: Promise<void>;
}

export class PtyManager {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly events: PtyEvents,
    private readonly log: Logger,
  ) {}

  has(paneId: string): boolean {
    return this.sessions.has(paneId);
  }

  isAlive(paneId: string): boolean {
    return this.sessions.get(paneId)?.alive ?? false;
  }

  open(opts: OpenOptions): TerminalHandle {
    if (this.sessions.get(opts.paneId)?.alive) throw new Error('terminal already running');
    this.discard(opts.paneId);

    const proc = pty.spawn(opts.shell, opts.args ?? [], {
      name: 'xterm-256color',
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      useConpty: true,
      env: { ...(process.env as Record<string, string>), TERM_PROGRAM: 'Quadro', ...opts.env },
    });

    const s: Session = {
      paneId: opts.paneId,
      proc,
      mirror: new TerminalMirror(opts.cols, opts.rows),
      alive: true,
      pending: '',
      flushTimer: undefined,
      command: opts.command,
      watchers: new Set(),
      mirrorQueue: Promise.resolve(),
    };
    this.sessions.set(opts.paneId, s);
    this.log.info('pty open', { paneId: opts.paneId, pid: proc.pid });

    proc.onData((data) => {
      s.pending += data;
      s.flushTimer ??= setTimeout(() => this.flush(s), COALESCE_MS);
    });
    proc.onExit(({ exitCode }) => {
      this.flush(s);
      s.alive = false;
      this.rejectWatchers(s, new Error('terminal exited'));
      this.log.info('pty exit', { paneId: s.paneId, code: exitCode });
      if (this.sessions.get(s.paneId) === s) this.events.onExit(s.paneId, exitCode);
    });
    return { paneId: opts.paneId, pid: proc.pid, cols: opts.cols, rows: opts.rows };
  }

  private flush(s: Session): void {
    if (s.flushTimer) clearTimeout(s.flushTimer);
    s.flushTimer = undefined;
    if (s.pending === '') return;
    const data = s.pending;
    s.pending = '';

    s.mirrorQueue = s.mirrorQueue.then(() => s.mirror.write(data)).catch(() => undefined);
    if (s.command !== undefined) {
      const cmd = s.command;
      s.command = undefined;
      s.proc.write(`${cmd}\r`);
    }
    this.testWatchers(s, data);
    if (this.sessions.get(s.paneId) === s) this.events.onOutput(s.paneId, data);
  }

  input(paneId: string, data: string): void {
    const s = this.sessions.get(paneId);
    if (s?.alive) s.proc.write(data);
  }

  resize(paneId: string, cols: number, rows: number): void {
    const s = this.sessions.get(paneId);
    if (!s) return;
    s.mirror.resize(cols, rows);
    if (s.alive) s.proc.resize(cols, rows);
  }

  async attach(paneId: string): Promise<AttachInfo | undefined> {
    const s = this.sessions.get(paneId);
    if (!s) return undefined;
    this.flush(s);
    await s.mirrorQueue;
    return { snapshot: s.mirror.serialize(), cols: s.mirror.cols, rows: s.mirror.rows, alive: s.alive };
  }

  /** Bounded text read of the screen history (see TerminalMirror.readLines). */
  async readLines(paneId: string, sinceLine?: number, capBytes?: number): Promise<ReadResult | undefined> {
    const s = this.sessions.get(paneId);
    if (!s) return undefined;
    this.flush(s);
    await s.mirrorQueue;
    return s.mirror.readLines(sinceLine, capBytes);
  }

  /** Resolves with the matched text when new output matches `re`; rejects on timeout or exit. */
  waitForPattern(paneId: string, re: RegExp, timeoutMs: number): Promise<string> {
    const s = this.sessions.get(paneId);
    if (!s) return Promise.reject(new Error('terminal not found'));
    if (!s.alive) return Promise.reject(new Error('terminal exited'));
    const flags = re.flags.replace(/[gy]/g, '');
    return new Promise((resolve, reject) => {
      const w: Watcher = {
        re: new RegExp(re.source, flags),
        tail: '',
        resolve,
        reject,
        timer: setTimeout(() => {
          s.watchers.delete(w);
          reject(new Error('timeout waiting for pattern'));
        }, Math.min(Math.max(timeoutMs, 0), WAIT_MAX_MS)),
      };
      s.watchers.add(w);
    });
  }

  private testWatchers(s: Session, data: string): void {
    if (s.watchers.size === 0) return;
    const clean = data.replace(ANSI_RE, '');
    for (const w of [...s.watchers]) {
      w.tail = (w.tail + clean).slice(-PATTERN_TAIL_CHARS);
      const m = w.re.exec(w.tail);
      if (m) {
        clearTimeout(w.timer);
        s.watchers.delete(w);
        w.resolve(m[0]);
      }
    }
  }

  private rejectWatchers(s: Session, err: Error): void {
    for (const w of s.watchers) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    s.watchers.clear();
  }

  private discard(paneId: string): void {
    const s = this.sessions.get(paneId);
    if (!s) return;
    this.sessions.delete(paneId);
    if (s.flushTimer) clearTimeout(s.flushTimer);
    this.rejectWatchers(s, new Error('terminal closed'));
    s.mirror.dispose();
  }

  /** Kills the process tree and forgets the session. */
  async close(paneId: string): Promise<void> {
    const s = this.sessions.get(paneId);
    if (!s) return;
    const pid = s.proc.pid;
    const wasAlive = s.alive;
    this.discard(paneId);
    if (wasAlive) {
      try {
        await killTree(pid);
      } catch (e) {
        this.log.warn('killTree failed', { paneId, err: String(e) });
      }
    }
    // No proc.kill(): the tree is already dead and node-pty's kill would spawn a console-list agent that fails noisily.
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }
}
