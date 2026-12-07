import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyGhError, findGh } from './gh.js';
import { compareVersions, fileMatchesDigest, isNewerRelease, parseDigest, parseRelease, sha256File } from './releases.js';

const HEX = 'a'.repeat(64);
const sample = {
  tagName: 'v0.5.1',
  name: 'Quadro 0.5.1',
  publishedAt: '2026-11-24T00:00:00Z',
  body: '- novidade',
  isPrerelease: false,
  assets: [
    { name: 'other.zip', digest: `sha256:${'b'.repeat(64)}` },
    { name: 'Quadro-Setup.exe', digest: `sha256:${HEX.toUpperCase()}`, size: 10 },
  ],
};

describe('compareVersions', () => {
  it('compares numerically, not lexically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.4.0', '0.5.0')).toBeLessThan(0);
  });
  it('rejects invalid versions', () => {
    expect(() => compareVersions('abc', '1.0.0')).toThrow();
  });
});

describe('parseRelease', () => {
  it('picks the installer asset and its digest', () => {
    const r = parseRelease(JSON.stringify(sample));
    expect(r).toMatchObject({ tag: 'v0.5.1', version: '0.5.1', name: 'Quadro 0.5.1', body: '- novidade', prerelease: false });
    expect(r.asset).toEqual({ name: 'Quadro-Setup.exe', sha256: HEX, size: 10 });
  });
  it('has no asset when the installer is missing, and no digest when GitHub has none', () => {
    expect(parseRelease({ ...sample, assets: [] }).asset).toBeUndefined();
    expect(parseRelease({ ...sample, assets: [{ name: 'Quadro-Setup.exe' }] }).asset).toEqual({ name: 'Quadro-Setup.exe' });
  });
  it('throws without tagName', () => {
    expect(() => parseRelease({ name: 'x' })).toThrow();
    expect(() => parseRelease('not json')).toThrow();
  });
});

describe('isNewerRelease', () => {
  const rel = parseRelease(sample);
  it('is true only for newer stable releases', () => {
    expect(isNewerRelease('0.5.0', rel)).toBe(true);
    expect(isNewerRelease('0.5.1', rel)).toBe(false);
    expect(isNewerRelease('0.6.0', rel)).toBe(false);
  });
  it('ignores prereleases', () => {
    expect(isNewerRelease('0.5.0', { ...rel, prerelease: true })).toBe(false);
    expect(isNewerRelease('0.5.0', { ...rel, version: '0.6.0-beta.1' })).toBe(false);
  });
});

describe('digest', () => {
  it('parses only sha256 digests', () => {
    expect(parseDigest(`sha256:${HEX}`)).toBe(HEX);
    expect(parseDigest('sha512:abc')).toBeUndefined();
    expect(parseDigest(`sha256:${HEX.slice(1)}`)).toBeUndefined();
    expect(parseDigest(undefined)).toBeUndefined();
  });
  it('checks a file against the digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quadro-digest-'));
    const file = join(dir, 'f.bin');
    writeFileSync(file, 'conteúdo');
    const good = createHash('sha256').update('conteúdo').digest('hex');
    expect(await sha256File(file)).toBe(good);
    expect(await fileMatchesDigest(file, good.toUpperCase())).toBe(true);
    expect(await fileMatchesDigest(file, HEX)).toBe(false);
  });
});

describe('gh helpers', () => {
  it('classifies gh failures', () => {
    expect(classifyGhError('To get started with GitHub CLI, please run:  gh auth login')).toBe('gh-auth');
    expect(classifyGhError('HTTP 401: Bad credentials')).toBe('gh-auth');
    expect(classifyGhError('release not found')).toBe('not-found');
    expect(classifyGhError('GraphQL: Could not resolve to a Repository with the name')).toBe('not-found');
    expect(classifyGhError('error connecting to api.github.com')).toBe('network');
  });
  it('finds gh on PATH without a shell', () => {
    const dirs = ['C:\\a', 'C:\\b'];
    const env = { PATH: dirs.join(process.platform === 'win32' ? ';' : ':') };
    const found = findGh(env, (p) => p.startsWith('C:\\b'));
    expect(found?.startsWith('C:\\b')).toBe(true);
    expect(findGh(env, () => false)).toBeUndefined();
  });
});
