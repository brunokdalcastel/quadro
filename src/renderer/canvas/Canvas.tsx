import { LinksLayer } from './LinksLayer.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pane } from '../../shared/types.js';
import { DEFAULT_VIEWPORT } from '../../shared/types.js';
import { useStore } from '../state/store.js';
import { Group } from './Group.js';
import { PaneFrame } from './PaneFrame.js';
import { fitToRects, isVisible, screenToWorld, visibleWorld, zoomAt } from './viewport.js';
import { Minimap } from './Minimap.js';
import { StatusBar } from './StatusBar.js';
import { daemon } from '../daemon/client.js';
import { visiblePanes } from '../state/visible.js';

const EMPTY: Pane[] = [];

export function Canvas({ projectId }: { projectId: string }) {
  const allPanes = useStore((s) => s.panes[projectId]) ?? EMPTY;
  // The project coordinator is a hidden pane: it lives in its own bar, never on the canvas.
  const panes = useMemo(() => visiblePanes(allPanes), [allPanes]);
  const groups = useStore((s) => s.groups[projectId]) ?? [];
  const vp = useStore((s) => s.viewport[projectId]) ?? DEFAULT_VIEWPORT;
  const setViewport = useStore((s) => s.setViewport);
  const focusId = useStore((s) => s.ui.focusId);
  const selection = useStore((s) => s.ui.selection);
  const setMenu = useStore((s) => s.setMenu);
  const focus = useStore((s) => s.focus);
  const clearSelection = useStore((s) => s.clearSelection);
  const agentStatus = useStore((s) => s.agentStatus);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const setError = useStore((s) => s.setError);

  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1280, h: 800 });
  const [spaceDown, setSpaceDown] = useState(false);
  const pan = useRef<{ x: number; y: number } | undefined>(undefined);
  const vpRef = useRef(vp);
  vpRef.current = vp;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });

    // Non-passive so Ctrl+wheel can be prevented from zooming the whole page.
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (e.ctrlKey) setViewport(projectId, zoomAt(vpRef.current, point, -e.deltaY * 0.0015));
      else setViewport(projectId, { ...vpRef.current, x: vpRef.current.x - e.deltaX, y: vpRef.current.y - e.deltaY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });

    const isTyping = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.closest('.xterm') !== null);
    const down = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && !isTyping(e.target)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [projectId, setViewport]);

  // Maximized pane: covers the visible canvas (16 px inset) at the current zoom; Esc restores.
  const maximizedId = useStore((s) => s.maximizedPaneId);
  const setMaximizedPaneId = useStore((s) => s.setMaximizedPaneId);
  const view = visibleWorld(vp, size);
  const inset = 16 / vp.zoom;
  const maxRect = { x: view.x + inset, y: view.y + inset, w: view.w - 2 * inset, h: view.h - 2 * inset };
  useEffect(() => {
    if (!maximizedId) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMaximizedPaneId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximizedId, setMaximizedPaneId]);

  const agentPanes = panes.filter((p) => p.kind === 'agent');
  const working = agentPanes.filter((p) => {
    const st = agentStatus[p.id];
    return st === 'working' || st === 'awaiting_approval';
  }).length;
  const fit = (list: readonly Pane[]): void => {
    const next = fitToRects(list.map((p) => p.rect), size);
    if (next) setViewport(projectId, next);
  };

  const visibleIds = useMemo(() => new Set(panes.filter((p) => isVisible(p.rect, vp, size, 200)).map((p) => p.id)), [panes, vp, size]);

  return (
    <div
      ref={ref}
      data-testid="canvas"
      className={`canvas${spaceDown ? ' pan-ready' : ''}`}
      style={{ backgroundPosition: `${vp.x}px ${vp.y}px`, backgroundSize: `${24 * vp.zoom}px ${24 * vp.zoom}px` }}
      onPointerDown={(e) => {
        const bg = e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('world');
        setMenu(null);
        if (e.button === 1 || (e.button === 0 && (spaceDown || bg))) {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          pan.current = { x: e.clientX, y: e.clientY };
          if (bg && e.button === 0) {
            focus(undefined);
            clearSelection();
          }
        }
      }}
      onPointerMove={(e) => {
        const p = pan.current;
        if (!p) return;
        setViewport(projectId, { ...vpRef.current, x: vpRef.current.x + e.clientX - p.x, y: vpRef.current.y + e.clientY - p.y });
        pan.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        if (pan.current) e.currentTarget.releasePointerCapture(e.pointerId);
        pan.current = undefined;
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        const world = screenToWorld(vp, { x: e.clientX - rect.left, y: e.clientY - rect.top });
        setMenu({ x: e.clientX, y: e.clientY, world });
      }}
    >
      <div className="world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}>
        <LinksLayer panes={panes} />
        {groups.map((g) => (
          <Group key={g.id} group={g} zoom={vp.zoom} />
        ))}
        {panes.map((p, i) => {
          const max = p.id === maximizedId;
          return (
            <PaneFrame
              key={p.id}
              pane={p}
              zoom={vp.zoom}
              visible={max || visibleIds.has(p.id)}
              focused={focusId === p.id}
              selected={selection.includes(p.id)}
              z={i + 1}
              maximized={max}
              rectOverride={max ? maxRect : undefined}
            />
          );
        })}
      </div>
      <Minimap panes={panes} vp={vp} screen={size} focusId={focusId} selection={selection} onViewport={(v) => setViewport(projectId, v)} />
      <StatusBar
        vp={vp}
        screen={size}
        agents={agentPanes.length}
        working={working}
        onAgents={() => setSidebarOpen(true)}
        onArrange={() => {
          void daemon
            .call('panes.arrange', { projectId })
            .then(() => fit(visiblePanes(useStore.getState().panes[projectId] ?? [])))
            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
        }}
        onFit={() => fit(panes)}
        onViewport={(v) => setViewport(projectId, v)}
      />
    </div>
  );
}
