import { useMemo, useRef } from 'react';
import type { Pane, Viewport } from '../../shared/types.js';
import { centerOnPoint, fromMap, minimapTransform, toMap, visibleWorld, type Size } from './viewport.js';

const MAP: Size = { w: 160, h: 100 };

interface Props {
  panes: readonly Pane[];
  vp: Viewport;
  screen: Size;
  focusId: string | undefined;
  selection: readonly string[];
  onViewport(vp: Viewport): void;
}

/** Bottom-left overview: pane rectangles and the visible area; click or drag to move the view. */
export function Minimap({ panes, vp, screen, focusId, selection, onViewport }: Props) {
  const view = visibleWorld(vp, screen);
  const rects = useMemo(() => panes.map((p) => p.rect), [panes]);
  const t = minimapTransform(rects, view, MAP);
  // While dragging, keep the transform from the drag start so the map does not slide under the pointer.
  const drag = useRef<typeof t | undefined>(undefined);

  const moveTo = (e: React.PointerEvent<HTMLDivElement>, tr: typeof t): void => {
    const box = e.currentTarget.getBoundingClientRect();
    const world = fromMap(tr, { x: e.clientX - box.left, y: e.clientY - box.top });
    onViewport(centerOnPoint(world, vp, screen));
  };

  const v = toMap(t, view);
  return (
    <div
      className="minimap"
      style={{ width: MAP.w, height: MAP.h }}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = t;
        moveTo(e, t);
      }}
      onPointerMove={(e) => {
        if (drag.current) moveTo(e, drag.current);
      }}
      onPointerUp={(e) => {
        drag.current = undefined;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      title="Clique ou arraste para mover a visão"
    >
      {panes.map((p) => {
        const r = toMap(t, p.rect);
        const cls = p.id === focusId ? ' focused' : selection.includes(p.id) ? ' selected' : '';
        return <div key={p.id} className={`minimap-pane${cls}`} style={{ left: r.x, top: r.y, width: Math.max(2, r.w), height: Math.max(2, r.h) }} />;
      })}
      <div className="minimap-view" style={{ left: v.x, top: v.y, width: v.w, height: v.h }} />
    </div>
  );
}
