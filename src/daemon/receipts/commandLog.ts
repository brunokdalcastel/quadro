import type { Store } from '../store/index.js';
import { teamOf } from '../orchestration/teamLimits.js';
import type { AgentEvent, ReceiptCommand } from '../../shared/types.js';

/** Last commands kept per pane. */
const KEEP_PER_PANE = 200;
/** Receipt limits: commands and bytes of the whole list. */
export const RECEIPT_MAX_COMMANDS = 50;
export const RECEIPT_MAX_BYTES = 32 * 1024;
/** What a worker result carries from its last turn. */
export const TURN_MAX_COMMANDS = 20;
export const TURN_MAX_BYTES = 16 * 1024;
const COMMAND_CAP = 2048;
const TAIL_LINES = 20;
const TAIL_BYTES = 2048;

/** The shell command of a tool call, or undefined when the tool is not a shell: Claude `Bash`, Codex `shell`, agy `execute`. */
export function isCommandTool(name: string, input: unknown): string | undefined {
  const cmd = typeof input === 'object' && input !== null ? (input as Record<string, unknown>)['command'] : undefined;
  if (typeof cmd !== 'string' || cmd.trim() === '') return undefined;
  return name === 'Bash' || name === 'shell' || name === 'execute' ? cmd : undefined;
}

/** The last lines of a command's output, at most 20 lines and 2 KB (cut at the start, so the end stays). */
export function tailOf(output: string | undefined): string {
  if (!output) return '';
  const lines = output.replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n');
  let text = lines.slice(-TAIL_LINES).join('\n');
  if (Buffer.byteLength(text) > TAIL_BYTES) text = Buffer.from(text).subarray(-TAIL_BYTES).toString('utf8').replace(/^�+/, '');
  return text;
}

/** A command counts as a test run when it starts with one of the project's test commands. */
export function isTestCommand(command: string, testCommands: readonly string[]): boolean {
  const c = command.trim().replace(/\s+/g, ' ');
  return testCommands.some((t) => {
    const p = t.trim().replace(/\s+/g, ' ');
    return p !== '' && (c === p || c.startsWith(`${p} `));
  });
}

interface Entry {
  paneId: string;
  itemId: string;
  seq?: number;
  command: string;
  startedAt: number;
  ok: boolean;
  exitCode?: number;
  durationMs: number;
  tail: string;
}

interface OpenCall {
  command: string;
  startedAt: number;
  seq?: number;
}

export interface CommandLogDeps {
  store: Pick<Store, 'panes'>;
  /** Test commands in force for a pane (its team's rules). */
  testCommandsFor: (paneId: string) => readonly string[];
  now?: () => number;
}

/** Fits the entries in the count and byte limits, in order; the rest is only counted. */
function fit<T extends { command: string; tail: string }>(list: T[], maxCount: number, maxBytes: number): { kept: T[]; more: number } {
  const kept: T[] = [];
  let bytes = 0;
  for (const c of list) {
    const size = Buffer.byteLength(c.command) + Buffer.byteLength(c.tail) + 64;
    if (kept.length >= maxCount || (kept.length > 0 && bytes + size > maxBytes)) break;
    kept.push(c);
    bytes += size;
  }
  return { kept, more: list.length - kept.length };
}

/**
 * Remembers the shell commands each agent ran (command, exit code, duration, the tail of the output) so the lead's
 * receipt and a worker's result can cite them (M4). Fed by every agent event; never throws.
 */
export class CommandLog {
  private readonly open = new Map<string, Map<string, OpenCall>>();
  private readonly done = new Map<string, Entry[]>();
  private readonly turnStarts = new Map<string, number>();
  /** Panes whose current turn already has a start mark. */
  private readonly inTurn = new Set<string>();

  constructor(private readonly d: CommandLogDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  ingest(paneId: string, e: AgentEvent, seq?: number): void {
    switch (e.type) {
      case 'status':
        if (e.status === 'working' && !this.inTurn.has(paneId)) {
          this.inTurn.add(paneId);
          this.turnStarts.set(paneId, this.now());
        }
        if (e.status === 'exited') this.inTurn.delete(paneId);
        return;
      case 'turn.end':
        this.inTurn.delete(paneId);
        return;
      case 'tool.start': {
        const command = isCommandTool(e.name, e.input);
        if (command === undefined) return;
        const calls = this.open.get(paneId) ?? new Map<string, OpenCall>();
        calls.set(e.itemId, { command: command.slice(0, COMMAND_CAP), startedAt: this.now(), ...(seq !== undefined && { seq }) });
        this.open.set(paneId, calls);
        return;
      }
      case 'tool.end': {
        const calls = this.open.get(paneId);
        const call = calls?.get(e.itemId);
        if (!calls || !call) return;
        calls.delete(e.itemId);
        const entry: Entry = {
          paneId,
          itemId: e.itemId,
          command: call.command,
          startedAt: call.startedAt,
          ok: e.ok,
          durationMs: Math.max(0, this.now() - call.startedAt),
          tail: tailOf(e.output),
          ...(call.seq !== undefined && { seq: call.seq }),
          ...(e.exitCode !== undefined && { exitCode: e.exitCode }),
        };
        this.done.set(paneId, [...(this.done.get(paneId) ?? []), entry].slice(-KEEP_PER_PANE));
        return;
      }
      default:
        return;
    }
  }

  forget(paneId: string): void {
    this.open.delete(paneId);
    this.done.delete(paneId);
    this.turnStarts.delete(paneId);
    this.inTurn.delete(paneId);
  }

  /** When the current (or last) turn of a pane began, ms. */
  turnStart(paneId: string): number | undefined {
    return this.turnStarts.get(paneId);
  }

  private toReceipt(e: Entry, number: number, testCommands: readonly string[]): ReceiptCommand {
    return {
      paneId: e.paneId,
      paneNumber: number,
      itemId: e.itemId,
      ...(e.seq !== undefined && { seq: e.seq }),
      command: e.command,
      ok: e.ok,
      ...(e.exitCode !== undefined && { exitCode: e.exitCode }),
      durationMs: e.durationMs,
      tail: e.tail,
      test: isTestCommand(e.command, testCommands),
    };
  }

  /**
   * The commands of the lead and of its workers that started in `[from, to]`, oldest first, within the receipt
   * limits (50 commands, 32 KB); `more` counts what did not fit.
   */
  teamWindow(leadId: string, from: number, to: number): { commands: ReceiptCommand[]; more: number } {
    const lead = this.d.store.panes.get(leadId);
    if (!lead) return { commands: [], more: 0 };
    const tests = this.d.testCommandsFor(leadId);
    const members = this.d.store.panes.listByProject(lead.projectId).filter((p) => p.id === leadId || teamOf(this.d.store, p.id)?.id === leadId);
    const all = members
      .flatMap((p) => (this.done.get(p.id) ?? []).filter((e) => e.startedAt >= from && e.startedAt <= to).map((e) => ({ e, number: p.number })))
      .sort((a, b) => a.e.startedAt - b.e.startedAt)
      .map(({ e, number }) => this.toReceipt(e, number, tests));
    const { kept, more } = fit(all, RECEIPT_MAX_COMMANDS, RECEIPT_MAX_BYTES);
    return { commands: kept, more };
  }

  /** The commands of the pane's last turn (20 commands, 16 KB), for a worker's result. */
  lastTurn(paneId: string): ReceiptCommand[] {
    const pane = this.d.store.panes.get(paneId);
    const from = this.turnStarts.get(paneId);
    if (!pane || from === undefined) return [];
    const tests = this.d.testCommandsFor(paneId);
    const list = (this.done.get(paneId) ?? []).filter((e) => e.startedAt >= from).map((e) => this.toReceipt(e, pane.number, tests));
    return fit(list, TURN_MAX_COMMANDS, TURN_MAX_BYTES).kept;
  }
}
