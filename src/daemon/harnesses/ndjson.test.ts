import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { NdjsonParser, NdjsonReader } from './ndjson.js';

function collect(maxLine?: number) {
  const objs: unknown[] = [];
  const junk: string[] = [];
  const p = new NdjsonParser(
    (o) => objs.push(o),
    (j) => junk.push(j),
    maxLine,
  );
  return { p, objs, junk };
}

describe('NdjsonParser', () => {
  it('splits lines across chunk boundaries', () => {
    const { p, objs } = collect();
    p.push('{"a":1}\n{"b"');
    p.push(':2}\n');
    expect(objs).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('handles CRLF and blank lines', () => {
    const { p, objs } = collect();
    p.push('{"a":1}\r\n\r\n{"b":2}\n');
    expect(objs).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('sends non-JSON lines to onJunk without breaking the stream', () => {
    const { p, objs, junk } = collect();
    p.push('hello\n{"ok":true}\n');
    expect(junk).toEqual(['hello']);
    expect(objs).toEqual([{ ok: true }]);
  });

  it('does not split multibyte characters across Buffer chunks', () => {
    const { p, objs } = collect();
    const b = Buffer.from('{"t":"olá ✓"}\n');
    p.push(b.subarray(0, 9));
    p.push(b.subarray(9));
    expect(objs).toEqual([{ t: 'olá ✓' }]);
  });

  it('flushes a trailing line without newline on end()', () => {
    const { p, objs } = collect();
    p.push('{"a":1}');
    expect(objs).toEqual([]);
    p.end();
    expect(objs).toEqual([{ a: 1 }]);
  });

  it('discards an oversized line that spans chunks and recovers', () => {
    const { p, objs, junk } = collect(20);
    p.push('{"big":"' + 'x'.repeat(30));
    p.push('x'.repeat(30) + '"}\n{"ok":1}\n');
    expect(objs).toEqual([{ ok: 1 }]);
    expect(junk).toHaveLength(1);
  });

  it('discards an oversized line that arrives whole', () => {
    const { p, objs, junk } = collect(10);
    p.push('{"big":"' + 'y'.repeat(50) + '"}\n{"a":1}\n');
    expect(objs).toEqual([{ a: 1 }]);
    expect(junk).toHaveLength(1);
  });
});

describe('NdjsonReader', () => {
  it('reads from a stream and flushes at end', async () => {
    const objs: unknown[] = [];
    const s = Readable.from([Buffer.from('{"a":1}\n{"b":'), Buffer.from('2}')]);
    NdjsonReader(
      s,
      (o) => objs.push(o),
      () => {},
    );
    await new Promise((r) => s.once('end', r));
    expect(objs).toEqual([{ a: 1 }, { b: 2 }]);
  });
});
