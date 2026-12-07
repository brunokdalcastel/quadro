import type { SearchHit } from '../../shared/types.js';

export interface HitGroup {
  /** `paneId`, plus `:archive` for archived conversations (shown apart from the live one). */
  key: string;
  paneId: string;
  paneNumber: number;
  paneTitle: string;
  archived: boolean;
  hits: SearchHit[];
}

/** Hits grouped by pane, groups in the order of their newest hit (the hits arrive newest first). */
export function groupHits(hits: readonly SearchHit[]): HitGroup[] {
  const groups = new Map<string, HitGroup>();
  for (const h of hits) {
    const archived = h.source === 'archive';
    const key = archived ? `${h.paneId}:archive` : h.paneId;
    let g = groups.get(key);
    if (!g) {
      g = { key, paneId: h.paneId, paneNumber: h.paneNumber, paneTitle: h.paneTitle, archived, hits: [] };
      groups.set(key, g);
    }
    g.hits.push(h);
  }
  return [...groups.values()];
}

/** "agora", "há 5 min", "há 3 h", "ontem", "há 4 dias" or the date (dd/mm/aaaa) past a week. */
export function relativeTime(ts: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'agora';
  const m = Math.floor(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'ontem';
  if (d < 7) return `há ${d} dias`;
  const dt = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()}`;
}

/** `text` cut at the [start, end) `ranges` (sorted, may overlap): pieces with `mark` set for the matched ones. */
export function splitByRanges(text: string, ranges: readonly (readonly [number, number])[]): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const start = Math.max(a, at);
    const end = Math.min(b, text.length);
    if (end <= start) continue;
    if (start > at) out.push({ text: text.slice(at, start), mark: false });
    out.push({ text: text.slice(start, end), mark: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

/** Words of the query (what the pane looks for when the item has no seq). */
export const queryTerms = (q: string): string[] => q.split(/\s+/).map((t) => t.replace(/["*^():{}[\]+]/g, '')).filter((t) => t !== '');
