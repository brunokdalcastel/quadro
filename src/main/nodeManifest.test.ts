import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadManifest, verifyNodeDir, type NodeManifest } from './nodeManifest.js';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('verifyNodeDir', () => {
  let dir: string;
  let manifest: NodeManifest;
  const files: Record<string, string> = { 'node.exe': 'exe', 'daemon/index.mjs': 'daemon', 'node_modules/node-pty/lib/index.js': 'pty' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'quadro-manifest-'));
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), body);
    }
    manifest = { version: 1, node: '24.13.0', files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])) };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('accepts an intact folder', async () => {
    expect(await verifyNodeDir(dir, manifest)).toEqual({ ok: true });
  });

  it('detects a changed byte', async () => {
    writeFileSync(join(dir, 'daemon', 'index.mjs'), 'daemoN');
    expect(await verifyNodeDir(dir, manifest)).toEqual({ ok: false, mismatched: ['daemon/index.mjs'], missing: [], extra: [] });
  });

  it('detects a missing file', async () => {
    rmSync(join(dir, 'node.exe'));
    expect(await verifyNodeDir(dir, manifest)).toEqual({ ok: false, mismatched: [], missing: ['node.exe'], extra: [] });
  });

  it('detects an extra file', async () => {
    writeFileSync(join(dir, 'daemon', 'evil.mjs'), 'x');
    expect(await verifyNodeDir(dir, manifest)).toEqual({ ok: false, mismatched: [], missing: [], extra: ['daemon/evil.mjs'] });
  });

  it('a missing folder fails with every file missing', async () => {
    const r = await verifyNodeDir(join(dir, 'nope'), manifest);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.missing).toHaveLength(3);
  });

  it('loadManifest reads node-manifest.json and rejects a bad one', async () => {
    writeFileSync(join(dir, 'node-manifest.json'), JSON.stringify(manifest));
    expect(await loadManifest(dir)).toEqual(manifest);
    writeFileSync(join(dir, 'node-manifest.json'), JSON.stringify({ version: 2 }));
    await expect(loadManifest(dir)).rejects.toThrow();
  });
});
