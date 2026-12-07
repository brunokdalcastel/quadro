import { describe, expect, it } from 'vitest';
import { RateLimiter } from './controlRoutes.js';

describe('RateLimiter', () => {
  it('allows the limit and then refuses until the window moves', () => {
    let t = 0;
    const l = new RateLimiter(3, 1000, () => t);
    expect([l.allow('p'), l.allow('p'), l.allow('p'), l.allow('p')]).toEqual([true, true, true, false]);
    t = 1001;
    expect(l.allow('p')).toBe(true);
  });
  it('counts each pane separately', () => {
    const l = new RateLimiter(1, 1000, () => 0);
    expect(l.allow('a')).toBe(true);
    expect(l.allow('b')).toBe(true);
    expect(l.allow('a')).toBe(false);
  });
});
