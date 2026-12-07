import { describe, expect, it } from 'vitest';
import { classifyQuotaError, isCodexQuotaInfo } from './quotaError.js';

const now = 1_800_000_000_000;
const sec = now / 1000;

describe('classifyQuotaError', () => {
  it('recognizes the usage-limit texts of each CLI', () => {
    for (const message of [
      "Claude AI usage limit reached|1800003600",
      "You've hit your limit · resets 3pm (America/Sao_Paulo)",
      "You've hit your usage limit. Upgrade to Pro or try again at 3:05 PM.",
      'stream error: 429 Too Many Requests',
      'Rate limit exceeded, please retry later',
      'quota exceeded for this account',
    ]) {
      expect(classifyQuotaError({ agent: 'claude', message, now }).quota, message).toBe(true);
    }
  });

  it('does not flag ordinary turn errors', () => {
    for (const message of ['turn failed (error_during_execution)', 'claude exited with code 1', 'model not found: opus-9', 'Error: file accurate.ts not found', 'migrate 4290 rows failed']) {
      expect(classifyQuotaError({ agent: 'codex', message, now })).toEqual({ quota: false });
    }
  });

  it('uses the structured signal even without matching text', () => {
    expect(classifyQuotaError({ agent: 'codex', message: 'something went wrong', structured: true, now }).quota).toBe(true);
    expect(isCodexQuotaInfo('usageLimitExceeded')).toBe(true);
    expect(isCodexQuotaInfo('rateLimitExceeded')).toBe(true);
    expect(isCodexQuotaInfo('contextWindowExceeded')).toBe(false);
    expect(isCodexQuotaInfo({ httpConnectionFailed: { httpStatusCode: 429 } })).toBe(false);
  });

  it('Claude: a full window reported in the last minute counts; an old one does not', () => {
    const windows = [{ id: 'five_hour', label: '5 h', used: 1, resetsAt: sec + 3600 }];
    expect(classifyQuotaError({ agent: 'claude', message: 'turn failed', recentWindows: windows, windowsAt: now - 30_000, now })).toEqual({ quota: true, resetsAt: sec + 3600 });
    expect(classifyQuotaError({ agent: 'claude', message: 'turn failed', recentWindows: windows, windowsAt: now - 120_000, now })).toEqual({ quota: false });
    // Codex has no such rule (its windows come from a different event).
    expect(classifyQuotaError({ agent: 'codex', message: 'turn failed', recentWindows: windows, windowsAt: now, now })).toEqual({ quota: false });
  });

  it('resetsAt comes from the full window, else the most used; never one in the past', () => {
    const windows = [
      { id: 'seven_day', label: '7 dias', used: 0.6, resetsAt: sec + 86_400 },
      { id: 'five_hour', label: '5 h', used: 0.9, resetsAt: sec + 600 },
    ];
    expect(classifyQuotaError({ agent: 'codex', message: 'usage limit', recentWindows: windows, windowsAt: now - 10 * 60_000, now })).toEqual({ quota: true, resetsAt: sec + 600 });
    const full = [...windows, { id: 'opus', label: 'opus', used: 1, resetsAt: sec + 50 }];
    expect(classifyQuotaError({ agent: 'claude', message: 'x', recentWindows: full, windowsAt: now, now })).toEqual({ quota: true, resetsAt: sec + 50 });
    const past = [{ id: 'five_hour', label: '5 h', used: 1, resetsAt: sec - 5 }];
    expect(classifyQuotaError({ agent: 'claude', message: 'usage limit', recentWindows: past, windowsAt: now, now })).toEqual({ quota: true });
  });
});
