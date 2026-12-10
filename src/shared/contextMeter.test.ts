import { describe, expect, it } from 'vitest';
import { contextLabel, contextLevel, contextTitle, formatTokens, formatTokensExact } from './contextMeter.js';

describe('contextLevel', () => {
  it('uses 70% and 90% as the limits', () => {
    expect(contextLevel(69, 100)).toEqual({ pct: 69, level: 'ok' });
    expect(contextLevel(70, 100)).toEqual({ pct: 70, level: 'warn' });
    expect(contextLevel(89, 100)).toEqual({ pct: 89, level: 'warn' });
    expect(contextLevel(90, 100)).toEqual({ pct: 90, level: 'high' });
  });

  it('does not round a value just under the limit up to it', () => {
    expect(contextLevel(139_999, 200_000)).toEqual({ pct: 69, level: 'ok' });
  });

  it('caps the percent at 100', () => {
    expect(contextLevel(250, 200)).toEqual({ pct: 100, level: 'high' });
  });

  it('has no percent without a window', () => {
    expect(contextLevel(52_000)).toEqual({ level: 'ok' });
    expect(contextLevel(52_000, 0)).toEqual({ level: 'ok' });
  });
});

describe('formatTokens', () => {
  it('formats in pt-BR', () => {
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(52_118)).toBe('52 mil');
    expect(formatTokens(1_000_000)).toBe('1 mi');
    expect(formatTokens(1_234_567)).toBe('1,2 mi');
  });

  it('formats the exact count with dots', () => {
    expect(formatTokensExact(52_118)).toBe('52.118');
    expect(formatTokensExact(1_000_000)).toBe('1.000.000');
    expect(formatTokensExact(12)).toBe('12');
  });
});

describe('contextLabel / contextTitle', () => {
  it('shows the percent when the window is known', () => {
    expect(contextLabel(124_000, 200_000)).toBe('Contexto 62%');
    expect(contextTitle(124_000, 200_000)).toBe('124.000 / 200.000 tokens');
  });

  it('shows the token count otherwise', () => {
    expect(contextLabel(52_118)).toBe('52 mil tokens');
    expect(contextTitle(52_118)).toBe('52.118 tokens');
  });
});
