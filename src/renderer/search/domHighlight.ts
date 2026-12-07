import { fold, foldIndexed, originalRange } from '../../shared/textFold.js';

/**
 * Paints find matches with the CSS Custom Highlight API (`::highlight(quadro-find)` and `quadro-find-current`):
 * no DOM changes, so the Markdown of the messages stays as rendered. Each pane registers its own ranges and the
 * two global highlights are the union of them.
 */
const byPane = new Map<string, { all: Range[]; current?: Range }>();

function commit(): void {
  const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const H = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!reg || !H) return; // not available (tests, very old engines)
  const all: Range[] = [];
  const cur: Range[] = [];
  for (const v of byPane.values()) {
    all.push(...v.all);
    if (v.current) cur.push(v.current);
  }
  reg.set('quadro-find', new H(...all));
  reg.set('quadro-find-current', new H(...cur));
}

interface Segment {
  node: Text;
  /** Offset of this node's folded text in the row's folded text. */
  base: number;
  owner: number[];
  len: number;
}

/** Every occurrence of `query` (folded) inside `el`'s text, as DOM ranges, in document order. */
export function rangesIn(el: Element, query: string): Range[] {
  const q = fold(query);
  if (q === '') return [];
  const segs: Segment[] = [];
  let flat = '';
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const t = n as Text;
    const f = foldIndexed(t.data);
    segs.push({ node: t, base: flat.length, owner: f.owner, len: f.flat.length });
    flat += f.flat;
  }
  const locate = (g: number, end: boolean): { node: Text; offset: number } | undefined => {
    for (const s of segs) {
      const inside = end ? g > s.base && g <= s.base + s.len : g >= s.base && g < s.base + s.len;
      if (!inside) continue;
      const local = g - s.base;
      return { node: s.node, offset: end ? originalRange(s.owner, local - 1, local)[1] : (s.owner[local] ?? 0) };
    }
    return undefined;
  };
  const out: Range[] = [];
  for (let at = flat.indexOf(q); at !== -1; at = flat.indexOf(q, at + q.length)) {
    const a = locate(at, false);
    const b = locate(at + q.length, true);
    if (!a || !b) continue;
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    out.push(r);
  }
  return out;
}

export function setPaneHighlights(paneId: string, all: Range[], current: Range | undefined): void {
  byPane.set(paneId, { all, ...(current && { current }) });
  commit();
}

export function clearPaneHighlights(paneId: string): void {
  if (byPane.delete(paneId)) commit();
}

/**
 * Scrolls `scroller` so `target` sits in its middle. Done by hand: `scrollIntoView` would also scroll the canvas
 * (an `overflow: hidden` ancestor) and the pane may be scaled by the canvas zoom.
 */
export function scrollToTarget(scroller: HTMLElement, target: Element | Range): void {
  const box = scroller.getBoundingClientRect();
  const r = target.getBoundingClientRect();
  const scale = scroller.offsetHeight > 0 ? box.height / scroller.offsetHeight : 1;
  if (scale <= 0) return;
  const delta = (r.top + r.height / 2 - (box.top + box.height / 2)) / scale;
  scroller.scrollTop += delta;
}
