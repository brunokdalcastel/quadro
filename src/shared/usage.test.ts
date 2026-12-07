import { describe, expect, it } from 'vitest';
import { claudeUsageWindows, codexUsageWindows, contextWindow } from './usage.js';

describe('claudeUsageWindows', () => {
  it('reads the unified 5 h and 7 day windows', () => {
    const w = claudeUsageWindows({
      rateLimitType: 'seven_day',
      utilization: 0.81,
      unifiedWindows: { five_hour: { utilization: 0.14, resetsAt: 100 }, seven_day: { utilization: 0.81, resetsAt: 200 } },
    });
    expect(w).toEqual([
      { id: 'five_hour', label: '5 h', used: 0.14, resetsAt: 100 },
      { id: 'seven_day', label: '7 dias', used: 0.81, resetsAt: 200 },
    ]);
  });
  it('falls back to the single window and clamps', () => {
    expect(claudeUsageWindows({ rateLimitType: 'five_hour', utilization: 1.4, resetsAt: 5 })).toEqual([{ id: 'five_hour', label: '5 h', used: 1, resetsAt: 5 }]);
  });
  it('ignores junk', () => {
    expect(claudeUsageWindows(undefined)).toEqual([]);
    expect(claudeUsageWindows({})).toEqual([]);
    expect(claudeUsageWindows({ unifiedWindows: { five_hour: { utilization: 'x' } } })).toEqual([]);
  });
});

describe('codexUsageWindows', () => {
  it('labels windows by duration and converts percent', () => {
    const r = codexUsageWindows({
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 10 },
      secondary: { usedPercent: 40.5, windowDurationMins: 10080, resetsAt: null },
      planType: 'plus',
    });
    expect(r.plan).toBe('plus');
    expect(r.windows).toEqual([
      { id: 'primary', label: '5 h', used: 0.12, resetsAt: 10 },
      { id: 'secondary', label: '7 dias', used: 0.405 },
    ]);
  });
  it('handles a missing secondary window and unknown duration', () => {
    expect(codexUsageWindows({ primary: { usedPercent: 5, windowDurationMins: null, resetsAt: null }, secondary: null }).windows).toEqual([{ id: 'primary', label: 'principal', used: 0.05 }]);
    expect(codexUsageWindows(null).windows).toEqual([]);
  });
});

describe('contextWindow', () => {
  it('computes the fraction and rejects a zero size', () => {
    expect(contextWindow(25, 100)).toEqual({ id: 'context', label: 'contexto', used: 0.25 });
    expect(contextWindow(1, 0)).toBeUndefined();
  });
});
