import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../log.js';
import { listAces, restrictToCurrentUser } from './acl.js';
import { loadOrCreateToken, safeEqual } from './token.js';
import { tokenPath } from '../config/paths.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quadro-sec-'));
  process.env['QUADRO_DATA_DIR'] = dir;
});
afterEach(() => {
  delete process.env['QUADRO_DATA_DIR'];
  rmSync(dir, { recursive: true, force: true });
});

describe('token', () => {
  it('creates once and then reuses the same token', async () => {
    const a = await loadOrCreateToken();
    const b = await loadOrCreateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).toBe(a);
    expect(readFileSync(tokenPath(), 'utf8')).toBe(a);
  });

  it('safeEqual compares without throwing on different lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe.skipIf(process.platform !== 'win32')('acl (icacls)', () => {
  it('leaves only the current user in the ACL', async () => {
    const f = join(dir, 'secret');
    writeFileSync(f, 'x');
    await restrictToCurrentUser(f);
    const aces = await listAces(f);
    expect(aces).toHaveLength(1);
    expect(aces[0]?.toLowerCase()).toContain((process.env['USERNAME'] ?? '').toLowerCase());
  });
});

describe('logger', () => {
  it('writes JSON lines and rotates by size', () => {
    const log = createLogger(dir, { maxBytes: 200, files: 3 });
    for (let i = 0; i < 20; i++) log.info('line', { i });
    const first = readFileSync(join(dir, 'daemon.log'), 'utf8').trim().split('\n')[0] as string;
    expect(JSON.parse(first)).toMatchObject({ level: 'info', msg: 'line' });
    expect(() => readFileSync(join(dir, 'daemon.log.1'), 'utf8')).not.toThrow();
    expect(() => readFileSync(join(dir, 'daemon.log.2'), 'utf8')).not.toThrow();
    expect(() => readFileSync(join(dir, 'daemon.log.3'), 'utf8')).toThrow();
  });
});
