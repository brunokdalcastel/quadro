import { describe, expect, it } from 'vitest';
import { ageText, isExpired, level, liveWindows, pct, resetText, windowText, worstUsed } from './usageFormat.js';

describe('usageFormat', () => {
  it('rounds and clamps percent', () => {
    expect(pct(0.144)).toBe(14);
    expect(pct(1.7)).toBe(100);
    expect(pct(-1)).toBe(0);
  });
  it('picks a level by threshold', () => {
    expect(level(0.3)).toBe('ok');
    expect(level(0.69)).toBe('ok');
    expect(level(0.7)).toBe('warn');
    expect(level(0.89)).toBe('warn');
    expect(level(0.9)).toBe('bad');
  });
  it('describes age', () => {
    const now = 1_000_000_000;
    expect(ageText(now - 10_000, now)).toBe('agora');
    expect(ageText(now - 5 * 60_000, now)).toBe('há 5 min');
    expect(ageText(now - 3 * 3_600_000, now)).toBe('há 3 h');
    expect(ageText(now - 72 * 3_600_000, now)).toBe('há 3 dias');
  });
  it('describes the reset time', () => {
    const now = 1_000_000_000_000;
    expect(resetText(undefined, now)).toBeUndefined();
    expect(resetText(now / 1000 - 5, now)).toBe('já renovou');
    expect(resetText(now / 1000 + 20 * 60, now)).toBe('renova em 20 min');
    expect(resetText(now / 1000 + 130 * 60, now)).toBe('renova em 2 h 10 min');
    expect(resetText(now / 1000 + 5 * 86400, now)).toBe('renova em 5 dias');
  });

  it('takes the worst window', () => {
    expect(worstUsed([])).toBe(0);
    expect(worstUsed([{ used: 0.2 }, { used: 0.97 }, { used: 0.5 }])).toBe(0.97);
  });
  it('ignores quota windows that already reset', () => {
    const now = 1_800_000_000_000;
    const past = now / 1000 - 60;
    const future = now / 1000 + 3600;
    const ws = [
      { id: 'five_hour', label: '5 h', used: 0.52, resetsAt: past },
      { id: 'seven_day', label: '7 dias', used: 0.4, resetsAt: future },
      { id: 'context', label: 'contexto', used: 0.1 },
    ];
    expect(isExpired(ws[0]!, now)).toBe(true);
    expect(isExpired(ws[2]!, now)).toBe(false);
    expect(liveWindows(ws, now).map((w) => w.id)).toEqual(['seven_day', 'context']);
    expect(worstUsed(liveWindows(ws, now))).toBe(0.4);
    expect(liveWindows([ws[0]!], now)).toEqual([]);
    expect(windowText(ws[0]!, now, ': ')).toBe('5 h: renovou, sem dado novo');
    expect(windowText(ws[1]!, now)).toBe('7 dias 40% (renova em 1 h)');
  });
});
