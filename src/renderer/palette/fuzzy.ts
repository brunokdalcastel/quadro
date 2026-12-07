import { fold } from '../../shared/textFold.js';

export type PaletteKind = 'pane' | 'team' | 'project' | 'prompt' | 'action';

export interface PaletteItem {
  /** Stable across openings (recents are kept by id). */
  id: string;
  kind: PaletteKind;
  label: string;
  detail?: string;
  /** Pane number, so typing "12" puts pane 12 first. */
  number?: number;
  /** Shortcut hint shown on the right. */
  hint?: string;
  run(): void;
}

/** Most items the palette shows. */
export const PALETTE_LIMIT = 50;

const isWordStart = (t: string, i: number): boolean => i === 0 || /[\s\-_./:#·(]/.test(t[i - 1] ?? '');

/**
 * How well `query` matches `text`, ignoring case and accents; null when it does not match. A contiguous match scores
 * above any scattered one (more at the start of the text, then at the start of a word); a scattered match (the
 * letters in order) gains for word starts and runs of consecutive letters. Spaces in the query are ignored.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = fold(query).replace(/\s+/g, '');
  if (q === '') return 0;
  const t = fold(text);
  const compact = t.replace(/\s+/g, '');
  const at = t.indexOf(q);
  if (at !== -1) return 1000 + (at === 0 ? 200 : isWordStart(t, at) ? 100 : 0) - at - t.length / 100;
  if (compact.includes(q)) return 900 - t.length / 100; // "novoag" for "Novo agente"
  let score = 0;
  let from = 0;
  let prev = -2;
  for (const c of q) {
    const i = t.indexOf(c, from);
    if (i === -1) return null;
    score += 1;
    if (isWordStart(t, i)) score += 8;
    if (i === prev + 1) score += 4;
    if (i === 0) score += 10;
    score -= Math.min(i - from, 10) * 0.2;
    prev = i;
    from = i + 1;
  }
  return score - t.length / 100;
}

/**
 * Items in palette order for `query`. Empty query: the recents (most recent first), then the natural order. A
 * query that is a pane number puts that pane first. Otherwise by score of the label (the detail counts less).
 */
export function rankItems(query: string, items: readonly PaletteItem[], recents: readonly string[] = []): PaletteItem[] {
  const q = query.trim();
  if (q === '') {
    const byId = new Map(items.map((it) => [it.id, it]));
    const first = recents.map((id) => byId.get(id)).filter((it): it is PaletteItem => it !== undefined);
    const seen = new Set(first.map((it) => it.id));
    return [...first, ...items.filter((it) => !seen.has(it.id))].slice(0, PALETTE_LIMIT);
  }
  const num = /^#?\d+$/.test(q) ? Number(q.replace('#', '')) : undefined;
  const recentRank = new Map(recents.map((id, i) => [id, i]));
  const scored: { it: PaletteItem; score: number; order: number }[] = [];
  items.forEach((it, order) => {
    if (num !== undefined && it.number === num) {
      scored.push({ it, score: 1e6, order });
      return;
    }
    const label = fuzzyScore(q, it.label);
    const detail = it.detail ? fuzzyScore(q, it.detail) : null;
    const best = Math.max(label ?? -Infinity, detail === null ? -Infinity : detail - 500);
    if (best === -Infinity) return;
    const r = recentRank.get(it.id);
    scored.push({ it, score: best + (r === undefined ? 0 : 3 - r / 10), order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, PALETTE_LIMIT).map((s) => s.it);
}

/** `recents` with `id` moved to the front, at most `max` entries. */
export function pushRecent(recents: readonly string[], id: string, max = 20): string[] {
  return [id, ...recents.filter((x) => x !== id)].slice(0, max);
}
