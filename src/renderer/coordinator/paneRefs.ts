/**
 * The coordinator cites panes as `[[painel:N]]`. Before rendering the markdown, each reference becomes a
 * link to `#quadro-painel-N`, which the message renderer swaps for a pane chip. Code spans and fenced
 * blocks are left alone.
 */
// `[[painel:N]]` as instructed; models sometimes drop to `[painel N]`, accepted when it is not already a link.
const REF = /\[\[\s*(?:painel|panel)\s*:?\s*#?(\d{1,6})\s*\]\]|\[\s*(?:painel|panel)\s*:?\s*#?(\d{1,6})\s*\](?![(\[])/gi;
const HREF = /^#quadro-painel-(\d{1,6})$/;
const FENCE = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)/g;

export function paneRefHref(n: number): string {
  return `#quadro-painel-${n}`;
}

/** Pane number of a link produced by `linkPaneRefs`, or undefined for any other link. */
export function paneRefFromHref(href: string | undefined): number | undefined {
  const m = href === undefined ? null : HREF.exec(href);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

function linkInline(text: string): string {
  // Odd segments are inside backticks.
  return text
    .split(/(`+[^`]*`+)/)
    .map((seg, i) => (i % 2 === 1 ? seg : seg.replace(REF, (_m, a?: string, b?: string) => `[painel ${Number(a ?? b)}](${paneRefHref(Number(a ?? b))})`)))
    .join('');
}

export function linkPaneRefs(text: string): string {
  if (!/\[\s*(?:painel|panel)/i.test(text)) return text;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(FENCE)) {
    out += linkInline(text.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + linkInline(text.slice(last));
}

/** Pane numbers cited in a text, in order, without repeats. */
export function paneRefsIn(text: string): number[] {
  const seen = new Set<number>();
  for (const m of text.matchAll(REF)) seen.add(Number(m[1] ?? m[2]));
  return [...seen];
}
