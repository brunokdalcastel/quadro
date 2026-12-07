import type { Rect } from '../../shared/types.js';

export const AGENT_SIZE = { w: 640, h: 520 };
export const TERMINAL_SIZE = { w: 640, h: 380 };
export const NOTE_SIZE = { w: 420, h: 320 };

const MAX_RING = 200;

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function* candidates(anchor: Rect, size: { w: number; h: number }, gap: number): Generator<Rect> {
  const rightX = anchor.x + anchor.w + gap;
  const belowY = anchor.y + anchor.h + gap;
  // 1. the column right of the master, top to bottom
  for (let r = 0; r < 4; r++) yield { x: rightX, y: anchor.y + r * (size.h + gap), ...size };
  // 2. the row below the master, left to right
  for (let c = 0; c < 4; c++) yield { x: anchor.x + c * (size.w + gap), y: belowY, ...size };
  // 3. growing grid of columns to the right (every ring adds one column and one row)
  for (let ring = 1; ring <= MAX_RING; ring++) {
    for (let r = 0; r <= ring; r++) yield { x: rightX + ring * (size.w + gap), y: anchor.y + r * (size.h + gap), ...size };
    for (let c = 0; c < ring; c++) yield { x: rightX + c * (size.w + gap), y: anchor.y + ring * (size.h + gap), ...size };
  }
}

/**
 * First free rectangle of `size`, searching right of `anchor`, then below it, then in a growing grid.
 * Never overlaps `anchor` or any rect in `existing`.
 */
export function placeNear(anchor: Rect, size: { w: number; h: number }, existing: Rect[], gap = 24): Rect {
  const blockers = [anchor, ...existing];
  for (const c of candidates(anchor, size, gap)) {
    if (!blockers.some((b) => intersects(c, b))) return c;
  }
  // Practically unreachable: far away from everything.
  const maxRight = Math.max(...blockers.map((b) => b.x + b.w));
  return { x: maxRight + gap, y: anchor.y, ...size };
}

/** What `arrangeTeams` needs from a pane. */
export interface ArrangeItem {
  id: string;
  number: number;
  rect: Rect;
  ownerPaneId?: string | undefined;
  /** Team leads start a team block. */
  lead: boolean;
  /** Labels, grouped panes and hidden panes are never moved. */
  fixed: boolean;
}

const TEAM_GAP = 96;
const MEMBER_GAP = 24;
const MEMBERS_PER_ROW = 3;
const SOLOS_PER_ROW = 4;

/** Lays out `items` in rows of at most `perRow`, starting at (x, y). Returns the rects and the block size. */
function grid(items: ArrangeItem[], x: number, y: number, perRow: number): { rects: Map<string, Rect>; w: number; h: number } {
  const rects = new Map<string, Rect>();
  let rowY = y;
  let w = 0;
  for (let i = 0; i < items.length; i += perRow) {
    const row = items.slice(i, i + perRow);
    let cx = x;
    let rowH = 0;
    for (const it of row) {
      rects.set(it.id, { x: cx, y: rowY, w: it.rect.w, h: it.rect.h });
      cx += it.rect.w + MEMBER_GAP;
      rowH = Math.max(rowH, it.rect.h);
    }
    w = Math.max(w, cx - MEMBER_GAP - x);
    rowY += rowH + MEMBER_GAP;
  }
  return { rects, w, h: items.length === 0 ? 0 : rowY - MEMBER_GAP - y };
}

/**
 * "Reorganize": one column block per team (lead on top, its panes below in rows of 3),
 * teams left to right by pane number, then the loose panes in rows of 4. Sizes are kept;
 * the layout starts at the top-left corner of the panes being moved. Returns only rects that change.
 */
export function arrangeTeams(items: ArrangeItem[]): Map<string, Rect> {
  const movable = items.filter((i) => !i.fixed);
  if (movable.length === 0) return new Map();
  const byNumber = (a: ArrangeItem, b: ArrangeItem): number => a.number - b.number;
  const leads = movable.filter((i) => i.lead).sort(byNumber);
  const leadIds = new Set(leads.map((l) => l.id));
  const byId = new Map(movable.map((i) => [i.id, i]));
  /** The lead a pane belongs to, following owner links (worker → lead, worker's terminal → lead). */
  const teamOf = (it: ArrangeItem): string | undefined => {
    let cur: ArrangeItem | undefined = it;
    for (let hops = 0; cur?.ownerPaneId !== undefined && hops < 8; hops++) {
      if (leadIds.has(cur.ownerPaneId)) return cur.ownerPaneId;
      cur = byId.get(cur.ownerPaneId);
    }
    return undefined;
  };
  const members = new Map<string, ArrangeItem[]>(leads.map((l) => [l.id, []]));
  const solos: ArrangeItem[] = [];
  for (const it of movable.sort(byNumber)) {
    if (it.lead) continue;
    const team = teamOf(it);
    if (team) members.get(team)?.push(it);
    else solos.push(it);
  }

  const originX = Math.min(...movable.map((i) => i.rect.x));
  const originY = Math.min(...movable.map((i) => i.rect.y));
  const out = new Map<string, Rect>();
  let x = originX;
  for (const lead of leads) {
    out.set(lead.id, { x, y: originY, w: lead.rect.w, h: lead.rect.h });
    const block = grid(members.get(lead.id) ?? [], x, originY + lead.rect.h + MEMBER_GAP, MEMBERS_PER_ROW);
    for (const [id, r] of block.rects) out.set(id, r);
    x += Math.max(lead.rect.w, block.w) + TEAM_GAP;
  }
  for (const [id, r] of grid(solos, x, originY, SOLOS_PER_ROW).rects) out.set(id, r);

  for (const [id, r] of out) {
    const old = byId.get(id)?.rect;
    if (old && old.x === r.x && old.y === r.y) out.delete(id);
  }
  return out;
}

/** A team slot: the lead plus room for two columns and two rows of members (right of it and below it). */
export const TEAM_SLOT = { w: 3 * AGENT_SIZE.w + 2 * MEMBER_GAP, h: 3 * AGENT_SIZE.h + 2 * MEMBER_GAP };
const TEAM_SLOTS_PER_ROW = 3;
const MAX_TEAM_SLOTS = 400;

/**
 * Rect of a new team lead created by the project coordinator: the top-left corner of the first slot of a
 * grid of team slots (3 per row, from `origin`) whose whole area is free. The rest of the slot is left for
 * the workers the lead will spawn next to it.
 */
export function placeTeamLead(existing: Rect[], origin = { x: 0, y: 0 }): Rect {
  const stepX = TEAM_SLOT.w + TEAM_GAP;
  const stepY = TEAM_SLOT.h + TEAM_GAP;
  for (let i = 0; i < MAX_TEAM_SLOTS; i++) {
    const slot = { x: origin.x + (i % TEAM_SLOTS_PER_ROW) * stepX, y: origin.y + Math.floor(i / TEAM_SLOTS_PER_ROW) * stepY, ...TEAM_SLOT };
    if (!existing.some((r) => intersects(slot, r))) return { x: slot.x, y: slot.y, ...AGENT_SIZE };
  }
  const bottom = Math.max(origin.y, ...existing.map((r) => r.y + r.h));
  return { x: origin.x, y: bottom + TEAM_GAP, ...AGENT_SIZE };
}
