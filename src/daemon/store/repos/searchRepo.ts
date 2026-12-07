import type { DatabaseSync } from 'node:sqlite';
import type { SearchHit, SearchSource } from '../../../shared/types.js';

type Row = Record<string, unknown>;

/** Most terms a query keeps (the rest is ignored). */
const MAX_TERMS = 12;
/** Matches each FTS table returns before the project filter; the newest come first. */
const PER_SOURCE = 500;

/** Words of the user's input, without FTS syntax. Terms with no letter or digit are dropped. */
export function searchTerms(input: string): string[] {
  return input
    .split(/\s+/)
    .map((t) => t.replace(/["*^():{}[\]+]/g, ''))
    .filter((t) => /[\p{L}\p{N}]/u.test(t))
    .slice(0, MAX_TERMS);
}

/**
 * FTS5 MATCH expression for the user's input: every term quoted (so operators are literal) and ANDed. Terms with
 * 3 or more characters match as a prefix; shorter ones match whole tokens only (a 2-letter prefix scans most of
 * the index). Null when nothing searchable is left.
 */
export function toMatchQuery(input: string): string | null {
  const terms = searchTerms(input);
  if (terms.length === 0) return null;
  return terms.map((t) => ([...t].length >= 3 ? `"${t}"*` : `"${t}"`)).join(' AND ');
}

/** Lower case without diacritics, one string per code point of `s` (so offsets map back). */
function foldChars(s: string): string[] {
  return [...s].map((c) => c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
}

/**
 * A short piece of `text` around the first match of any term, compared without case or accents. `ranges` are
 * [start, end) offsets in the returned text (UTF-16, as JS strings index), whitespace becomes single spaces.
 */
export function makeSnippet(text: string, terms: readonly string[], radius = 60): { text: string; ranges: [number, number][] } {
  const chars = [...text.replace(/\s/g, ' ')];
  const folded = foldChars(chars.join(''));
  // folded string + map from each folded UTF-16 index to its code point index in `chars`
  let flat = '';
  const owner: number[] = [];
  folded.forEach((f, i) => {
    flat += f;
    for (let k = 0; k < f.length; k++) owner.push(i);
  });
  const matches: [number, number][] = [];
  for (const term of terms) {
    const t = foldChars(term).join('');
    if (!t) continue;
    for (let at = flat.indexOf(t); at !== -1; at = flat.indexOf(t, at + t.length)) {
      matches.push([owner[at] as number, (owner[at + t.length - 1] as number) + 1]);
    }
  }
  matches.sort((a, b) => a[0] - b[0]);
  const first = matches[0];
  const from = first ? Math.max(0, first[0] - radius) : 0;
  const to = first ? Math.min(chars.length, first[1] + radius) : Math.min(chars.length, radius * 2);
  const prefix = from > 0 ? '…' : '';
  const body = chars.slice(from, to).join('');
  const out = `${prefix}${body}${to < chars.length ? '…' : ''}`;
  // code point offsets → UTF-16 offsets in `out`
  const utf16 = (cp: number) => prefix.length + chars.slice(from, cp).join('').length;
  const ranges: [number, number][] = [];
  let lastEnd = -1;
  for (const [s, e] of matches) {
    if (s < from || e > to || s < lastEnd) continue;
    ranges.push([utf16(s), utf16(e)]);
    lastEnd = e;
  }
  return { text: out, ranges };
}

export function createSearchRepo(db: DatabaseSync) {
  const query = db.prepare(`
    SELECT * FROM (
      SELECT 'transcript' AS source, t.pane_id, t.seq, NULL AS session_id, t.ts, json_extract(t.json, '$.text') AS text,
             p.number, p.title
        FROM (SELECT rowid FROM transcript_fts WHERE transcript_fts MATCH :q ORDER BY rowid DESC LIMIT :per) f
        JOIN transcript t ON t.rowid = f.rowid
        JOIN panes p ON p.id = t.pane_id
       WHERE p.project_id = :project
      UNION ALL
      SELECT 'archive', a.pane_id, a.seq, a.session_id, a.ts, json_extract(a.json, '$.text'), p.number, p.title
        FROM (SELECT rowid FROM archive_fts WHERE archive_fts MATCH :q ORDER BY rowid DESC LIMIT :per) f
        JOIN transcript_archive a ON a.rowid = f.rowid
        JOIN panes p ON p.id = a.pane_id
       WHERE p.project_id = :project
      UNION ALL
      SELECT 'note', n.pane_id, NULL, NULL, n.updated_at, n.body, p.number, p.title
        FROM (SELECT rowid FROM notes_fts WHERE notes_fts MATCH :q ORDER BY rowid DESC LIMIT :per) f
        JOIN notes n ON n.rowid = f.rowid
        JOIN panes p ON p.id = n.pane_id
       WHERE p.project_id = :project
    ) ORDER BY ts DESC LIMIT :limit`);

  return {
    /** Newest matches of `input` in the project's transcripts, archived conversations and notes. */
    search(projectId: string, input: string, limit = 50): SearchHit[] {
      const q = toMatchQuery(input);
      if (!q) return [];
      const terms = searchTerms(input);
      const rows = query.all({ q, per: PER_SOURCE, project: projectId, limit }) as Row[];
      return rows.map((r) => {
        const s = makeSnippet((r['text'] as string | null) ?? '', terms);
        return {
          source: r['source'] as SearchSource,
          paneId: r['pane_id'] as string,
          paneNumber: r['number'] as number,
          paneTitle: r['title'] as string,
          ...(r['seq'] !== null && { seq: r['seq'] as number }),
          ...(r['session_id'] !== null && { sessionId: r['session_id'] as string }),
          ts: r['ts'] as number,
          snippet: s.text,
          ranges: s.ranges,
        };
      });
    },
  };
}
export type SearchRepo = ReturnType<typeof createSearchRepo>;
