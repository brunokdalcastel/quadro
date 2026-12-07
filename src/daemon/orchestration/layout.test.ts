import { describe, expect, it } from 'vitest';
import type { Rect } from '../../shared/types.js';
import { AGENT_SIZE, arrangeTeams, placeNear, placeTeamLead, TEAM_SLOT, type ArrangeItem } from './layout.js';

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Small deterministic PRNG so failures are reproducible. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe('placeNear', () => {
  const anchor: Rect = { x: 100, y: 100, w: 400, h: 300 };
  const size = { w: 200, h: 150 };

  it('prefers the spot right of the anchor, with the gap', () => {
    expect(placeNear(anchor, size, [])).toEqual({ x: 524, y: 100, w: 200, h: 150 });
  });

  it('goes below the anchor when the right column is taken', () => {
    const right: Rect[] = [0, 1, 2, 3].map((r) => ({ x: 524, y: 100 + r * 174, w: 200, h: 150 }));
    const p = placeNear(anchor, size, right);
    expect(p.y).toBe(424);
    expect(p.x).toBe(100);
  });

  it('never overlaps the anchor or existing panes in 50 random layouts', () => {
    const rand = rng(42);
    for (let i = 0; i < 50; i++) {
      const a: Rect = { x: Math.round(rand() * 2000 - 1000), y: Math.round(rand() * 2000 - 1000), w: 200 + Math.round(rand() * 600), h: 150 + Math.round(rand() * 400) };
      const existing: Rect[] = [];
      const n = Math.round(rand() * 25);
      for (let k = 0; k < n; k++) {
        existing.push({ x: a.x + Math.round(rand() * 2500 - 300), y: a.y + Math.round(rand() * 2000 - 300), w: 100 + Math.round(rand() * 500), h: 80 + Math.round(rand() * 400) });
      }
      const s = { w: 150 + Math.round(rand() * 500), h: 100 + Math.round(rand() * 400) };
      const p = placeNear(a, s, existing);
      expect(overlap(p, a), `case ${i} overlaps anchor`).toBe(false);
      for (const e of existing) expect(overlap(p, e), `case ${i} overlaps pane`).toBe(false);
    }
  });

  it('keeps finding room when many workers are spawned one after another', () => {
    const placed: Rect[] = [];
    for (let i = 0; i < 40; i++) placed.push(placeNear(anchor, size, placed));
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i] as Rect, placed[j] as Rect)).toBe(false);
    }
  });
});

describe('arrangeTeams', () => {
  const item = (id: string, number: number, x: number, y: number, extra: Partial<ArrangeItem> = {}): ArrangeItem => ({
    id,
    number,
    rect: { x, y, w: 100, h: 50 },
    lead: false,
    fixed: false,
    ...extra,
  });

  it('puts each team in a column block, lead on top and members in rows of 3', () => {
    const r = arrangeTeams([
      item('L2', 5, 900, 900, { lead: true }),
      item('L1', 1, 0, 0, { lead: true }),
      item('a', 2, 500, 500, { ownerPaneId: 'L1' }),
      item('b', 3, 600, 500, { ownerPaneId: 'L1' }),
      item('c', 4, 700, 500, { ownerPaneId: 'L1' }),
      item('d', 6, 800, 500, { ownerPaneId: 'L1' }),
      item('t', 7, 50, 50, { ownerPaneId: 'd' }),
    ]);
    expect(r.has('L1')).toBe(false); // already at the origin
    expect(r.get('a')).toEqual({ x: 0, y: 74, w: 100, h: 50 });
    expect(r.get('c')).toEqual({ x: 248, y: 74, w: 100, h: 50 });
    expect(r.get('d')).toEqual({ x: 0, y: 148, w: 100, h: 50 }); // 2nd row
    expect(r.get('t')).toEqual({ x: 124, y: 148, w: 100, h: 50 }); // follows d into L1's team
    expect(r.get('L2')).toEqual({ x: 348 + 96, y: 0, w: 100, h: 50 }); // after L1's block (3 members wide)
  });

  it('places loose panes after the teams and never moves fixed ones', () => {
    const r = arrangeTeams([item('L', 1, 0, 0, { lead: true }), item('s', 2, 10, 900), item('label', 3, 5000, 5000, { fixed: true })]);
    expect(r.get('s')).toEqual({ x: 196, y: 0, w: 100, h: 50 });
    expect(r.has('label')).toBe(false);
  });

  it('returns nothing when everything is fixed', () => {
    expect(arrangeTeams([item('x', 1, 0, 0, { fixed: true })]).size).toBe(0);
  });
});

describe('placeTeamLead', () => {
  it('starts at the origin of an empty canvas', () => {
    expect(placeTeamLead([])).toEqual({ x: 0, y: 0, ...AGENT_SIZE });
  });

  it('skips slots that hold any pane, keeping the whole slot free for the team', () => {
    const first = placeTeamLead([{ x: 1500, y: 1500, w: 50, h: 50 }]); // inside slot 0, far from its corner
    expect(first.x).toBe(TEAM_SLOT.w + 96);
    expect(first.y).toBe(0);
  });

  it('fills 3 slots per row, then the next row, never overlapping earlier teams', () => {
    const taken: Rect[] = [];
    for (let i = 0; i < 5; i++) {
      const r = placeTeamLead(taken);
      for (const t of taken) expect(overlap(r, t)).toBe(false);
      taken.push({ x: r.x, y: r.y, w: TEAM_SLOT.w, h: TEAM_SLOT.h });
    }
    expect(taken[3]).toMatchObject({ x: 0, y: TEAM_SLOT.h + 96 });
  });
});
