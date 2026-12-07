import { describe, expect, it } from 'vitest';
import { arrangeGrid } from './arrange.js';

const r = (w: number, h: number) => ({ x: 999, y: 999, w, h });

describe('arrangeGrid', () => {
  it('returns nothing for no panes', () => {
    expect(arrangeGrid([], { x: 0, y: 0 }, 10)).toEqual([]);
  });

  it('uses ceil(sqrt(n)) columns, row-major, with the gap', () => {
    const out = arrangeGrid([r(100, 50), r(100, 50), r(100, 50)], { x: 10, y: 20 }, 8);
    // 3 panes -> 2 columns
    expect(out[0]).toEqual({ x: 10, y: 20, w: 100, h: 50 });
    expect(out[1]).toEqual({ x: 118, y: 20, w: 100, h: 50 });
    expect(out[2]).toEqual({ x: 10, y: 78, w: 100, h: 50 });
  });

  it('sizes columns by the widest pane and rows by the tallest', () => {
    const out = arrangeGrid([r(100, 40), r(200, 80), r(50, 60), r(50, 60)], { x: 0, y: 0 }, 10);
    expect(out[1]?.x).toBe(110); // column 0 is 100 wide
    expect(out[2]?.y).toBe(90); // row 0 is 80 tall
  });
});
