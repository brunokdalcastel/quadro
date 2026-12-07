import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal } from '@xterm/headless';
import { READ_CAP_BYTES, TERMINAL_RING_LINES } from '../../shared/limits.js';

export interface ReadResult {
  text: string;
  /** Pass this as `sinceLine` on the next read. */
  nextLine: number;
  truncated: boolean;
}

/** Headless copy of a terminal screen: replay on reconnect and bounded text reads. */
export class TerminalMirror {
  private readonly term: Terminal;
  private readonly serializer = new SerializeAddon();

  constructor(cols = 80, rows = 24) {
    this.term = new Terminal({ cols, rows, scrollback: TERMINAL_RING_LINES, allowProposedApi: true });
    this.term.loadAddon(this.serializer as unknown as Parameters<Terminal['loadAddon']>[0]);
  }

  get cols(): number {
    return this.term.cols;
  }
  get rows(): number {
    return this.term.rows;
  }

  /** Resolves once xterm has parsed the data. */
  write(data: string): Promise<void> {
    return new Promise((resolve) => this.term.write(data, resolve));
  }

  resize(cols: number, rows: number): void {
    this.term.resize(cols, rows);
  }

  /** Escape sequences that recreate the current screen (normal buffer + scrollback). */
  serialize(): string {
    return this.serializer.serialize();
  }

  /**
   * Reads text from absolute buffer line `sinceLine`, bounded by `capBytes`.
   * Lines index the buffer (scrollback included); trailing blank lines are ignored.
   * With a cursor: oldest lines first, `truncated` says there is more.
   * Without one: the newest lines that fit.
   */
  readLines(sinceLine?: number, capBytes: number = READ_CAP_BYTES): ReadResult {
    const buf = this.term.buffer.normal;
    let end = buf.length;
    const lineAt = (i: number): string => buf.getLine(i)?.translateToString(true) ?? '';
    while (end > 0 && lineAt(end - 1) === '') end--;
    const size = (s: string): number => Buffer.byteLength(s, 'utf8') + 1;

    if (sinceLine === undefined) {
      const lines: string[] = [];
      let used = 0;
      let start = end;
      while (start > 0) {
        const l = lineAt(start - 1);
        if (used + size(l) > capBytes && lines.length > 0) break;
        lines.unshift(l);
        used += size(l);
        start--;
      }
      return { text: lines.join('\n'), nextLine: end, truncated: start > 0 };
    }

    const from = Math.max(0, Math.min(sinceLine, end));
    const lines: string[] = [];
    let used = 0;
    let i = from;
    while (i < end) {
      let l = lineAt(i);
      if (used + size(l) > capBytes) {
        if (lines.length > 0) break;
        l = Buffer.from(l, 'utf8').subarray(0, Math.max(0, capBytes - 1)).toString('utf8');
      }
      lines.push(l);
      used += size(l);
      i++;
    }
    return { text: lines.join('\n'), nextLine: i, truncated: i < end };
  }

  dispose(): void {
    this.term.dispose();
  }
}
