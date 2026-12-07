import { describe, expect, it } from 'vitest';
import { resizeRect } from './useDragResize.js';

const r = { x: 100, y: 100, w: 400, h: 300 };

describe('resizeRect', () => {
  it('grows from the south-east corner', () => {
    expect(resizeRect(r, 'se', 50, 20)).toEqual({ x: 100, y: 100, w: 450, h: 320 });
  });
  it('moves the origin when resizing from north-west', () => {
    expect(resizeRect(r, 'nw', -50, -20)).toEqual({ x: 50, y: 80, w: 450, h: 320 });
  });
  it('keeps the opposite edge fixed when hitting the minimum', () => {
    const out = resizeRect(r, 'w', 1000, 0);
    expect(out.w).toBe(320);
    expect(out.x + out.w).toBe(500);
  });
  it('enforces the minimum height from the south edge', () => {
    expect(resizeRect(r, 's', 0, -1000).h).toBe(200);
  });
});
