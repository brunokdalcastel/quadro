import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DaemonStartError, integrityMessage, resolveDaemonEntry, resolveNode } from './daemonLauncher.js';

describe('resolveDaemonEntry', () => {
  const res = join('C:', 'Quadro', 'resources');
  const packaged = join(res, 'node', 'daemon', 'index.mjs');

  it('uses resources/node/daemon when the packaged daemon exists', () => {
    expect(resolveDaemonEntry(res, join('C:', 'dev', 'out', 'main'), (p) => p === packaged)).toBe(packaged);
  });

  it('falls back to out/daemon in dev (resources is the Electron install dir)', () => {
    const dev = join('C:', 'dev', 'out', 'main');
    expect(resolveDaemonEntry(res, dev, () => false)).toBe(join(dev, '../daemon/index.mjs'));
  });

  it('falls back to dev when there is no resourcesPath', () => {
    const dev = join('C:', 'dev', 'out', 'main');
    expect(resolveDaemonEntry(undefined, dev, () => true)).toBe(join(dev, '../daemon/index.mjs'));
  });
});

describe('resolveNode', () => {
  const res = join('C:', 'Quadro', 'resources');
  const embedded = join(res, 'node', 'node.exe');
  const system = async (): Promise<string> => 'C:\nodejs\node.exe';

  it('packaged: uses resources/node/node.exe', async () => {
    await expect(resolveNode(res, true, (p) => p === embedded, system)).resolves.toBe(embedded);
  });

  it('packaged without the embedded node: fails and never falls back to the system Node', async () => {
    const err = await resolveNode(res, true, () => false, system).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DaemonStartError);
    expect((err as Error).message).toContain('Reinstale');
  });

  it('dev: uses the system Node', async () => {
    await expect(resolveNode(res, false, () => true, system)).resolves.toBe('C:\nodejs\node.exe');
  });
});

describe('integrityMessage', () => {
  it('lists up to 10 files and counts the rest', () => {
    const many = Array.from({ length: 12 }, (_, i) => `f${i}`);
    const msg = integrityMessage({ mismatched: many, missing: [], extra: [] });
    expect(msg).toContain('alterado: f0');
    expect(msg).toContain('alterado: f9');
    expect(msg).not.toContain('f10');
    expect(msg).toContain('e mais 2');
    expect(msg).toContain('Reinstale o Quadro.');
  });
});
