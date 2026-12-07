import type { Rect } from '../../shared/types.js';

/**
 * Lays panes out in a grid starting at `origin`: columns = ceil(sqrt(n)), row-major order.
 * Each cell is as wide as the widest pane of its column and as tall as the tallest pane of its row.
 */
export function arrangeGrid(panes: readonly Rect[], origin: { x: number; y: number }, gap: number): Rect[] {
  const n = panes.length;
  if (n === 0) return [];
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const colW = new Array<number>(cols).fill(0);
  const rowH = new Array<number>(rows).fill(0);
  panes.forEach((p, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    colW[c] = Math.max(colW[c] ?? 0, p.w);
    rowH[r] = Math.max(rowH[r] ?? 0, p.h);
  });
  const colX: number[] = [];
  let x = origin.x;
  for (let c = 0; c < cols; c++) {
    colX.push(x);
    x += (colW[c] ?? 0) + gap;
  }
  const rowY: number[] = [];
  let y = origin.y;
  for (let r = 0; r < rows; r++) {
    rowY.push(y);
    y += (rowH[r] ?? 0) + gap;
  }
  return panes.map((p, i) => ({ x: colX[i % cols] ?? 0, y: rowY[Math.floor(i / cols)] ?? 0, w: p.w, h: p.h }));
}
