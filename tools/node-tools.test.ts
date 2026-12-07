import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs build tools, no type declarations
import { parseShasums } from './fetch-node.mjs';
// @ts-expect-error -- plain .mjs build tools, no type declarations
import { buildManifest, nodePtyFilter } from './stage-node.mjs';

describe('parseShasums', () => {
  const a = 'a'.repeat(64);
  const b = 'B'.repeat(64);
  const text = `${a}  node-v24.13.0-linux-x64.tar.xz\r\n${b}  node-v24.13.0-win-x64.zip\n`;

  it('finds the hash of the exact file name (lower-cased)', () => {
    expect(parseShasums(text, 'node-v24.13.0-win-x64.zip')).toBe('b'.repeat(64));
  });

  it('returns undefined for a missing file or a prefix match', () => {
    expect(parseShasums(text, 'node-v24.13.0-win-x64')).toBeUndefined();
    expect(parseShasums('', 'x.zip')).toBeUndefined();
  });
});

describe('nodePtyFilter', () => {
  it.each([
    ['package.json', true],
    ['lib/index.js', true],
    ['build/Release/conpty/conpty.dll', true],
    ['prebuilds/win32-x64/pty.node', true],
    ['prebuilds\\win32-x64\\conpty.node', true],
    ['prebuilds/win32-arm64/pty.node', false],
    ['prebuilds/darwin-x64/pty.node', false],
    ['prebuilds/win32-x64/pty.pdb', false],
    ['lib/index.js.map', false],
    ['lib/terminal.test.js', false],
    ['src/win/conpty.cc', false],
    ['README.md', false],
    ['deps/winpty/x.c', false],
  ])('%s → %s', (p, expected) => {
    expect(nodePtyFilter(p)).toBe(expected);
  });
});

describe('buildManifest', () => {
  it('hashes every file with sorted / paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quadro-stage-'));
    try {
      mkdirSync(join(dir, 'daemon'));
      writeFileSync(join(dir, 'node.exe'), 'n');
      writeFileSync(join(dir, 'daemon', 'index.mjs'), 'd');
      const m = await buildManifest(dir, '24.13.0');
      const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
      expect(m).toEqual({ version: 1, node: '24.13.0', files: { 'daemon/index.mjs': sha('d'), 'node.exe': sha('n') } });
      expect(Object.keys(m.files)).toEqual(['daemon/index.mjs', 'node.exe']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
