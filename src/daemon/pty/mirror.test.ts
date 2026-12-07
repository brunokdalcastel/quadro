import { describe, expect, it } from 'vitest';
import { TerminalMirror } from './mirror.js';

describe('TerminalMirror.readLines', () => {
  it('reads from a cursor and advances it', async () => {
    const m = new TerminalMirror(40, 5);
    await m.write('one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\n');
    const a = m.readLines(0);
    expect(a.text).toBe('one\ntwo\nthree\nfour\nfive\nsix');
    expect(a.truncated).toBe(false);
    await m.write('seven\r\n');
    const b = m.readLines(a.nextLine);
    expect(b.text).toBe('seven');
    expect(m.readLines(b.nextLine).text).toBe('');
    m.dispose();
  });

  it('caps bytes and reports truncation, then continues from nextLine', async () => {
    const m = new TerminalMirror(40, 5);
    await m.write('aaaa\r\nbbbb\r\ncccc\r\ndddd\r\n');
    const a = m.readLines(0, 10); // 5 bytes per line incl. newline
    expect(a.text).toBe('aaaa\nbbbb');
    expect(a.truncated).toBe(true);
    const b = m.readLines(a.nextLine, 100);
    expect(b.text).toBe('cccc\ndddd');
    expect(b.truncated).toBe(false);
    m.dispose();
  });

  it('without a cursor returns the newest lines that fit', async () => {
    const m = new TerminalMirror(40, 5);
    await m.write('aaaa\r\nbbbb\r\ncccc\r\ndddd\r\n');
    const t = m.readLines(undefined, 10);
    expect(t.text).toBe('cccc\ndddd');
    expect(t.truncated).toBe(true);
    m.dispose();
  });

  it('cuts a single oversized line and serializes the screen', async () => {
    const m = new TerminalMirror(80, 5);
    await m.write('x'.repeat(50) + '\r\n');
    const r = m.readLines(0, 8);
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(8);
    expect(m.serialize()).toContain('xxxx');
    m.dispose();
  });
});
