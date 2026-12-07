import type { Pane, Rect } from '../../shared/types.js';

export interface Pt {
  x: number;
  y: number;
}

export interface LinkGeom {
  /** SVG path (cubic bezier) in world coordinates. */
  d: string;
  a: Pt;
  b: Pt;
  mid: Pt;
}

export interface Link {
  key: string;
  from: Pane;
  to: Pane;
}

/** A link goes from the pane that owns (created) another pane to that pane. */
export function buildLinks(panes: readonly Pane[]): Link[] {
  const byId = new Map(panes.map((p) => [p.id, p]));
  const out: Link[] = [];
  for (const p of panes) {
    const owner = p.ownerPaneId ? byId.get(p.ownerPaneId) : undefined;
    if (owner && owner.id !== p.id) out.push({ key: linkKey(owner.id, p.id), from: owner, to: p });
  }
  return out;
}

export const linkKey = (from: string, to: string): string => `${from}>${to}`;

const center = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function cubicMid(p0: Pt, p1: Pt, p2: Pt, p3: Pt): Pt {
  return {
    x: (p0.x + 3 * p1.x + 3 * p2.x + p3.x) / 8,
    y: (p0.y + 3 * p1.y + 3 * p2.y + p3.y) / 8,
  };
}

/** Connects the facing sides of two rects with a smooth curve; falls back to centre-to-centre when they overlap. */
export function linkGeometry(from: Rect, to: Rect): LinkGeom {
  const ca = center(from);
  const cb = center(to);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const gapX = Math.abs(dx) - (from.w + to.w) / 2;
  const gapY = Math.abs(dy) - (from.h + to.h) / 2;

  let a: Pt;
  let b: Pt;
  let c1: Pt;
  let c2: Pt;

  if (gapX <= 0 && gapY <= 0) {
    a = ca;
    b = cb;
    c1 = ca;
    c2 = cb;
  } else if (gapX >= gapY) {
    const s = Math.sign(dx) || 1;
    a = { x: s > 0 ? from.x + from.w : from.x, y: ca.y };
    b = { x: s > 0 ? to.x : to.x + to.w, y: cb.y };
    const off = Math.min(Math.max(Math.abs(b.x - a.x) / 2, 40), 240);
    c1 = { x: a.x + s * off, y: a.y };
    c2 = { x: b.x - s * off, y: b.y };
  } else {
    const s = Math.sign(dy) || 1;
    a = { x: ca.x, y: s > 0 ? from.y + from.h : from.y };
    b = { x: cb.x, y: s > 0 ? to.y : to.y + to.h };
    const off = Math.min(Math.max(Math.abs(b.y - a.y) / 2, 40), 240);
    c1 = { x: a.x, y: a.y + s * off };
    c2 = { x: b.x, y: b.y - s * off };
  }
  const f = (n: number): string => n.toFixed(1);
  return {
    d: `M ${f(a.x)} ${f(a.y)} C ${f(c1.x)} ${f(c1.y)}, ${f(c2.x)} ${f(c2.y)}, ${f(b.x)} ${f(b.y)}`,
    a,
    b,
    mid: cubicMid(a, c1, c2, b),
  };
}
