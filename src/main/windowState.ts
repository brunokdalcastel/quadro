import { readFileSync, writeFileSync } from 'node:fs';

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_WIDTH = 900;
export const MIN_HEIGHT = 560;
export const DEFAULT_STATE: WindowState = { width: 1400, height: 860, maximized: false };

/** Pixels of the title bar that must stay on some display so the window can still be dragged. */
const MIN_VISIBLE_W = 120;
const MIN_VISIBLE_H = 40;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);

/**
 * Turns whatever was saved into a usable state for the current displays:
 * size within [min, largest display], position kept only if its top strip lands on a display.
 */
export function clampState(raw: unknown, areas: Area[]): WindowState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const maxW = Math.max(MIN_WIDTH, ...areas.map((a) => a.width));
  const maxH = Math.max(MIN_HEIGHT, ...areas.map((a) => a.height));
  const width = Math.min(maxW, Math.max(MIN_WIDTH, num(r['width']) ?? DEFAULT_STATE.width));
  const height = Math.min(maxH, Math.max(MIN_HEIGHT, num(r['height']) ?? DEFAULT_STATE.height));
  const state: WindowState = { width, height, maximized: r['maximized'] === true };
  const x = num(r['x']);
  const y = num(r['y']);
  if (x === undefined || y === undefined) return state;
  const visible = areas.some((a) => {
    const w = Math.min(x + width, a.x + a.width) - Math.max(x, a.x);
    const h = Math.min(y + MIN_VISIBLE_H, a.y + a.height) - Math.max(y, a.y);
    return w >= MIN_VISIBLE_W && h >= MIN_VISIBLE_H;
  });
  return visible ? { ...state, x, y } : state;
}

export function loadWindowState(file: string, areas: Area[]): WindowState {
  try {
    return clampState(JSON.parse(readFileSync(file, 'utf8')) as unknown, areas);
  } catch {
    return clampState(undefined, areas);
  }
}

export function saveWindowState(file: string, state: WindowState): void {
  try {
    writeFileSync(file, JSON.stringify(state));
  } catch {
    /* best effort: losing the window position is harmless */
  }
}
