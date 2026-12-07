import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

export const NDJSON_MAX_LINE = 8 * 1024 * 1024;

/** Splits a text stream into JSON objects, one per line. Never throws on malformed input. */
export class NdjsonParser {
  private buf = '';
  private discarding = false;
  private readonly decoder = new StringDecoder('utf8');

  constructor(
    private readonly onObject: (obj: unknown) => void,
    private readonly onJunk: (line: string) => void,
    private readonly maxLine: number = NDJSON_MAX_LINE,
  ) {}

  push(chunk: Buffer | string): void {
    this.consume(typeof chunk === 'string' ? chunk : this.decoder.write(chunk));
  }

  /** Flushes a trailing line that had no newline. */
  end(): void {
    const tail = this.decoder.end();
    if (tail) this.consume(tail);
    if (!this.discarding && this.buf.trim().length > 0) this.line(this.buf);
    this.buf = '';
    this.discarding = false;
  }

  private consume(text: string): void {
    let rest = text;
    for (;;) {
      const nl = rest.indexOf('\n');
      if (nl < 0) break;
      const head = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      if (this.discarding) {
        this.discarding = false;
        this.buf = '';
        continue;
      }
      const full = this.buf + head;
      this.buf = '';
      if (full.length > this.maxLine) this.onJunk(`[line over ${this.maxLine} chars discarded]`);
      else this.line(full);
    }
    if (this.discarding) return;
    this.buf += rest;
    if (this.buf.length > this.maxLine) {
      this.buf = '';
      this.discarding = true;
      this.onJunk(`[line over ${this.maxLine} chars discarded]`);
    }
  }

  private line(raw: string): void {
    const s = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (s.trim().length === 0) return;
    let obj: unknown;
    try {
      obj = JSON.parse(s);
    } catch {
      this.onJunk(s.length > 500 ? `${s.slice(0, 500)}…` : s);
      return;
    }
    this.onObject(obj);
  }
}

/** `NdjsonReader(stream, onObject, onJunk)` per the Spec: wires a readable to an NdjsonParser. */
export function NdjsonReader(
  stream: Readable,
  onObject: (obj: unknown) => void,
  onJunk: (line: string) => void,
  maxLine?: number,
): NdjsonParser {
  const parser = new NdjsonParser(onObject, onJunk, maxLine);
  stream.on('data', (c: Buffer | string) => parser.push(c));
  stream.on('end', () => parser.end());
  return parser;
}
