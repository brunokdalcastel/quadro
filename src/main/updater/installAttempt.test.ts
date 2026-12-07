import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyAttempt, clearAttempt, INSTALL_GRACE_MS, readAttempt, writeAttempt } from './installAttempt.js';

const a = { version: '0.5.4', at: 1_000, log: 'C:/tmp/install.log' };

describe('classifyAttempt', () => {
  it('is none without a marker', () => {
    expect(classifyAttempt(undefined, '0.5.3', 0)).toEqual({ kind: 'none' });
  });
  it('is done once the new version runs', () => {
    expect(classifyAttempt(a, '0.5.4', 2_000)).toEqual({ kind: 'done' });
    expect(classifyAttempt(a, '0.6.0', 2_000)).toEqual({ kind: 'done' });
  });
  it('is in progress inside the grace period, failed after it', () => {
    expect(classifyAttempt(a, '0.5.3', 1_000 + INSTALL_GRACE_MS - 1).kind).toBe('in-progress');
    expect(classifyAttempt(a, '0.5.3', 1_000 + INSTALL_GRACE_MS).kind).toBe('failed');
  });
  it('forgets an unreadable version', () => {
    expect(classifyAttempt({ ...a, version: 'x' }, '0.5.3', 1_000)).toEqual({ kind: 'done' });
  });
});

describe('attempt file', () => {
  it('round-trips and clears', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'quadro-att-')), 'sub', 'install-attempt.json');
    expect(readAttempt(f)).toBeUndefined();
    writeAttempt(f, a);
    expect(readAttempt(f)).toEqual(a);
    clearAttempt(f);
    expect(readAttempt(f)).toBeUndefined();
  });
});
