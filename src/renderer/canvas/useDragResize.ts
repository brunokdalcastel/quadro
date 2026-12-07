import { useCallback, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Rect } from '../../shared/types.js';
import { MIN_PANE_H, MIN_PANE_W } from './constants.js';

export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Pure resize math: moves the edges named in `edge` by (dx, dy) world units, respecting the minimum size. */
export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, minW = MIN_PANE_W, minH = MIN_PANE_H): Rect {
  let { x, y, w, h } = start;
  if (edge.includes('e')) w = Math.max(minW, start.w + dx);
  if (edge.includes('s')) h = Math.max(minH, start.h + dy);
  if (edge.includes('w')) {
    w = Math.max(minW, start.w - dx);
    x = start.x + start.w - w;
  }
  if (edge.includes('n')) {
    h = Math.max(minH, start.h - dy);
    y = start.y + start.h - h;
  }
  return { x, y, w, h };
}

/** Pointer-driven move/resize. Deltas are divided by the current zoom to get world units. */
export function useDragResize(rect: Rect, zoom: number, onChange: (r: Rect) => void) {
  const start = useRef<{ rect: Rect; px: number; py: number; mode: 'move' | Edge } | undefined>(undefined);

  const begin = useCallback(
    (mode: 'move' | Edge) => (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = { rect, px: e.clientX, py: e.clientY, mode };
    },
    [rect],
  );

  const move = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const s = start.current;
      if (!s) return;
      const dx = (e.clientX - s.px) / zoom;
      const dy = (e.clientY - s.py) / zoom;
      onChange(s.mode === 'move' ? { ...s.rect, x: s.rect.x + dx, y: s.rect.y + dy } : resizeRect(s.rect, s.mode, dx, dy));
    },
    [zoom, onChange],
  );

  const end = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (start.current) e.currentTarget.releasePointerCapture(e.pointerId);
    start.current = undefined;
  }, []);

  return { begin, move, end };
}
