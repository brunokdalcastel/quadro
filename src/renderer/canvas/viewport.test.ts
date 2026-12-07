import { describe, expect, it } from 'vitest';
import { boundsOf, centerOn, fitToRects, fromMap, isVisible, minimapTransform, screenToWorld, toMap, visibleWorld, worldToScreen, zoomAt, ZOOM_MAX, ZOOM_MIN } from './viewport.js';

const vp = { x: 100, y: -50, zoom: 0.5 };

describe('viewport', () => {
  it('worldToScreen and screenToWorld are inverses', () => {
    const p = { x: 321, y: -42 };
    const back = screenToWorld(vp, worldToScreen(vp, p));
    expect(back.x).toBeCloseTo(p.x);
    expect(back.y).toBeCloseTo(p.y);
  });

  it('zoomAt keeps the point under the cursor fixed', () => {
    const cursor = { x: 400, y: 300 };
    const before = screenToWorld(vp, cursor);
    const next = zoomAt(vp, cursor, 0.4);
    expect(next.zoom).toBeGreaterThan(vp.zoom);
    const after = screenToWorld(next, cursor);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('zoomAt clamps to the limits', () => {
    expect(zoomAt({ x: 0, y: 0, zoom: 1.9 }, { x: 0, y: 0 }, 10).zoom).toBe(ZOOM_MAX);
    expect(zoomAt({ x: 0, y: 0, zoom: 0.2 }, { x: 0, y: 0 }, -10).zoom).toBe(ZOOM_MIN);
  });

  it('isVisible tests intersection with margin', () => {
    const screen = { w: 800, h: 600 };
    const id = { x: 0, y: 0, zoom: 1 };
    expect(isVisible({ x: 100, y: 100, w: 50, h: 50 }, id, screen)).toBe(true);
    expect(isVisible({ x: 900, y: 100, w: 50, h: 50 }, id, screen)).toBe(false);
    expect(isVisible({ x: 900, y: 100, w: 50, h: 50 }, id, screen, 200)).toBe(true);
    expect(isVisible({ x: -100, y: 0, w: 50, h: 50 }, id, screen)).toBe(false);
  });
});

describe('centerOn', () => {
  it('puts the rect centre at the screen centre and keeps the zoom', () => {
    const rect = { x: 1000, y: 400, w: 200, h: 100 };
    const next = centerOn(rect, vp, { w: 800, h: 600 });
    expect(next.zoom).toBe(vp.zoom);
    const c = worldToScreen(next, { x: 1100, y: 450 });
    expect(c.x).toBeCloseTo(400);
    expect(c.y).toBeCloseTo(300);
  });
});

describe('fit and minimap', () => {
  const a = { x: 0, y: 0, w: 400, h: 200 };
  const b = { x: 600, y: 300, w: 400, h: 200 };

  it('boundsOf covers every rect', () => {
    expect(boundsOf([])).toBeUndefined();
    expect(boundsOf([a, b])).toEqual({ x: 0, y: 0, w: 1000, h: 500 });
  });

  it('fitToRects frames the panes inside the margin and clamps the zoom', () => {
    const v = fitToRects([a, b], { w: 1096, h: 1000 })!;
    expect(v.zoom).toBe(1); // 1000 wide fits at 100% with 48 px margins
    expect(v.x).toBe(48);
    const far = fitToRects([a, { x: 100_000, y: 0, w: 10, h: 10 }], { w: 1000, h: 800 })!;
    expect(far.zoom).toBe(0.25);
    expect(fitToRects([], { w: 10, h: 10 })).toBeUndefined();
  });

  it('visibleWorld is the screen in world coordinates', () => {
    expect(visibleWorld({ x: -100, y: -50, zoom: 0.5 }, { w: 800, h: 600 })).toEqual({ x: 200, y: 100, w: 1600, h: 1200 });
  });

  it('minimapTransform fits panes and view into the map and round-trips points', () => {
    const view = { x: 0, y: 0, w: 1000, h: 500 };
    const t = minimapTransform([a, b], view, { w: 160, h: 100 }, 8);
    const m = toMap(t, view);
    expect(m.x).toBeCloseTo(8);
    expect(m.w).toBeCloseTo(144);
    expect(m.y + m.h / 2).toBeCloseTo(50); // centered vertically
    const p = fromMap(t, { x: m.x + m.w, y: m.y });
    expect(p.x).toBeCloseTo(1000);
    expect(p.y).toBeCloseTo(0);
  });
});
