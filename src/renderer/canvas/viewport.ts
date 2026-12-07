import type { Rect, Viewport } from '../../shared/types.js';

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 2.0;

export interface Point {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}

export const clampZoom = (z: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

/** Viewport transform is `translate(x, y) scale(zoom)` applied to world coordinates. */
export function worldToScreen(vp: Viewport, p: Point): Point {
  return { x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y };
}

export function screenToWorld(vp: Viewport, p: Point): Point {
  return { x: (p.x - vp.x) / vp.zoom, y: (p.y - vp.y) / vp.zoom };
}

/** Zooms by `delta` (multiplicative steps via exp) keeping the world point under `point` fixed. */
export function zoomAt(vp: Viewport, point: Point, delta: number): Viewport {
  const zoom = clampZoom(vp.zoom * Math.exp(delta));
  if (zoom === vp.zoom) return vp;
  const world = screenToWorld(vp, point);
  return { zoom, x: point.x - world.x * zoom, y: point.y - world.y * zoom };
}

/** Viewport (same zoom) that puts the centre of `rect` at the centre of the screen. */
export function centerOn(rect: Rect, vp: Viewport, screen: Size): Viewport {
  return { zoom: vp.zoom, x: screen.w / 2 - (rect.x + rect.w / 2) * vp.zoom, y: screen.h / 2 - (rect.y + rect.h / 2) * vp.zoom };
}

/** True when `rect` (world coords) intersects the screen area, expanded by `margin` screen pixels. */
export function isVisible(rect: Rect, vp: Viewport, screen: Size, margin = 0): boolean {
  const left = rect.x * vp.zoom + vp.x;
  const top = rect.y * vp.zoom + vp.y;
  const right = left + rect.w * vp.zoom;
  const bottom = top + rect.h * vp.zoom;
  return right >= -margin && bottom >= -margin && left <= screen.w + margin && top <= screen.h + margin;
}

/** Smallest rect containing all `rects` (undefined for none). */
export function boundsOf(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y };
}

export const FIT_ZOOM_MIN = 0.25;
export const FIT_ZOOM_MAX = 1;

/** "Fit": viewport that frames every rect with `margin` screen pixels around, zoom in [0.25, 1]. */
export function fitToRects(rects: readonly Rect[], screen: Size, margin = 48): Viewport | undefined {
  const b = boundsOf(rects);
  if (!b) return undefined;
  const zx = (screen.w - 2 * margin) / Math.max(1, b.w);
  const zy = (screen.h - 2 * margin) / Math.max(1, b.h);
  const zoom = Math.min(FIT_ZOOM_MAX, Math.max(FIT_ZOOM_MIN, Math.min(zx, zy)));
  return centerOn(b, { x: 0, y: 0, zoom }, screen);
}

/** The world area the screen currently shows. */
export function visibleWorld(vp: Viewport, screen: Size): Rect {
  const tl = screenToWorld(vp, { x: 0, y: 0 });
  return { x: tl.x, y: tl.y, w: screen.w / vp.zoom, h: screen.h / vp.zoom };
}

export interface MapTransform {
  scale: number;
  /** Map position of world (0, 0). */
  ox: number;
  oy: number;
}

/** Scale and offset that fit the panes plus the visible area into a `map`-sized box (centered, `pad` px inset). */
export function minimapTransform(rects: readonly Rect[], view: Rect, map: Size, pad = 8): MapTransform {
  const b = boundsOf([...rects, view]) ?? view;
  const scale = Math.min((map.w - 2 * pad) / Math.max(1, b.w), (map.h - 2 * pad) / Math.max(1, b.h));
  return { scale, ox: (map.w - b.w * scale) / 2 - b.x * scale, oy: (map.h - b.h * scale) / 2 - b.y * scale };
}

export const toMap = (t: MapTransform, r: Rect): Rect => ({ x: r.x * t.scale + t.ox, y: r.y * t.scale + t.oy, w: r.w * t.scale, h: r.h * t.scale });

export const fromMap = (t: MapTransform, p: Point): Point => ({ x: (p.x - t.ox) / t.scale, y: (p.y - t.oy) / t.scale });

/** Viewport (same zoom) centered on world point `p`. */
export function centerOnPoint(p: Point, vp: Viewport, screen: Size): Viewport {
  return { zoom: vp.zoom, x: screen.w / 2 - p.x * vp.zoom, y: screen.h / 2 - p.y * vp.zoom };
}
