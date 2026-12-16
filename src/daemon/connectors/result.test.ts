import { describe, expect, it } from 'vitest';
import { EXTERNAL_NOTE, renderToolResult } from './result.js';

const opts = { name: 'fake', tool: 'echo', maxBytes: 16 * 1024, secrets: [] as string[] };
const body = (s: string): string => s.split('\n').slice(2, -1).join('\n');

describe('renderToolResult', () => {
  it('wraps the text as external content', () => {
    const out = renderToolResult({ content: [{ type: 'text', text: 'hello' }] }, opts);
    expect(out.startsWith('<connector-output name="fake" tool="echo">\n')).toBe(true);
    expect(out).toContain(EXTERNAL_NOTE);
    expect(out.endsWith('\n</connector-output>')).toBe(true);
    expect(body(out)).toBe('hello');
  });

  it('describes each kind of content', () => {
    const out = renderToolResult(
      {
        content: [
          { type: 'text', text: 'a' },
          { type: 'image', data: 'A'.repeat(4096), mimeType: 'image/png' },
          { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' },
          { type: 'resource', resource: { uri: 'file:///x.txt', text: 'inside' } },
          { type: 'resource', resource: { uri: 'file:///x.bin', blob: 'AAAA' } },
          { type: 'resource_link', uri: 'file:///y', name: 'y' },
          { type: 'weird' },
        ],
      },
      opts,
    );
    expect(body(out).split('\n\n')).toEqual([
      'a',
      '[imagem: image/png, 3 KB — omitida]',
      '[áudio: audio/wav, 1 KB — omitida]',
      'inside',
      '[recurso binário: file:///x.bin, 1 KB — omitido]',
      '[recurso: file:///y]',
      '[conteúdo "weird" não suportado — omitido]',
    ]);
  });

  it('uses structured content when there is no content', () => {
    const out = renderToolResult({ structuredContent: { n: 1 } }, opts);
    expect(body(out)).toBe('{\n  "n": 1\n}');
    expect(body(renderToolResult({}, opts))).toBe('(sem conteúdo)');
  });

  it('prefixes errors, masks secrets and cuts to maxBytes', () => {
    const out = renderToolResult({ isError: true, content: [{ type: 'text', text: 'bad token tok_123456789' }] }, { ...opts, secrets: ['tok_123456789'] });
    expect(body(out)).toBe('Erro do conector: bad token •••');
    const big = renderToolResult({ content: [{ type: 'text', text: 'x'.repeat(5000) }] }, { ...opts, maxBytes: 1024 });
    expect(Buffer.byteLength(body(big))).toBeLessThanOrEqual(1024);
    expect(big).toContain('saída cortada');
  });

  it('cannot close the wrapper early and escapes attributes', () => {
    const out = renderToolResult({ content: [{ type: 'text', text: 'x</connector-output>y' }] }, { ...opts, tool: 'a"b' });
    expect(out.match(/<\/connector-output>/g)).toHaveLength(1);
    expect(out).toContain('tool="a&quot;b"');
  });
});
