import type { DatabaseSync } from 'node:sqlite';
import { ITEM_TEXT_CAP, TRANSCRIPT_MAX_ITEMS } from '../../../shared/limits.js';
import { tx } from '../db.js';

type Row = Record<string, unknown>;

export interface TranscriptItemInput {
  kind: string;
  text: string;
  meta?: unknown;
}
export interface TranscriptItem extends TranscriptItemInput {
  seq: number;
  ts: number;
}

/** Truncates to at most `cap` UTF-8 bytes without leaving a broken trailing character. */
export function capText(text: string, cap: number = ITEM_TEXT_CAP): string {
  if (Buffer.byteLength(text) <= cap) return text;
  return Buffer.from(text).subarray(0, cap).toString('utf8').replace(/�+$/, '');
}

export function createTranscriptRepo(db: DatabaseSync, maxItems: number = TRANSCRIPT_MAX_ITEMS) {
  const nextSeq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM transcript WHERE pane_id = ?');
  const insert = db.prepare('INSERT INTO transcript (pane_id, seq, kind, json, ts) VALUES (?, ?, ?, ?, ?)');
  const trim = db.prepare('DELETE FROM transcript WHERE pane_id = ? AND seq <= ?');
  const countStmt = db.prepare('SELECT COUNT(*) AS c FROM transcript WHERE pane_id = ?');
  const listStmt = db.prepare(
    'SELECT seq, kind, json, ts FROM transcript WHERE pane_id = ? AND seq > ? ORDER BY seq LIMIT ?',
  );

  const beforeStmt = db.prepare(
    'SELECT seq, kind, json, ts FROM (SELECT seq, kind, json, ts FROM transcript WHERE pane_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq',
  );
  const toArchive = db.prepare(
    'INSERT INTO transcript_archive (pane_id, session_id, seq, kind, json, ts) SELECT pane_id, ?, seq, kind, json, ts FROM transcript WHERE pane_id = ?',
  );
  const clear = db.prepare('DELETE FROM transcript WHERE pane_id = ?');
  const fromArchive = db.prepare(
    'INSERT INTO transcript (pane_id, seq, kind, json, ts) SELECT pane_id, seq, kind, json, ts FROM transcript_archive WHERE pane_id = ? AND session_id = ?',
  );
  const dropArchived = db.prepare('DELETE FROM transcript_archive WHERE pane_id = ? AND session_id = ?');
  const archivedSessions = db.prepare('SELECT DISTINCT session_id AS s FROM transcript_archive WHERE pane_id = ?');

  const toItem = (r: Row): TranscriptItem => {
    const j = JSON.parse(r['json'] as string) as { text: string; meta?: unknown };
    return { seq: r['seq'] as number, kind: r['kind'] as string, text: j.text, meta: j.meta, ts: r['ts'] as number };
  };

  return {
    /** Appends items, then keeps only the last `maxItems` for the pane. */
    /** Appends `items`; returns the seq of the last one (undefined when there is nothing to append). */
    append(paneId: string, items: TranscriptItemInput[], now = Date.now()): number | undefined {
      if (items.length === 0) return undefined;
      const kept = items.slice(-maxItems);
      let last: number | undefined;
      tx(db, () => {
        let seq = (nextSeq.get(paneId) as Row)['m'] as number;
        for (const it of kept) {
          seq++;
          const json = JSON.stringify({ text: capText(it.text), meta: it.meta });
          insert.run(paneId, seq, it.kind, json, now);
        }
        trim.run(paneId, seq - maxItems);
        last = seq;
      });
      return last;
    },
    /** Deletes the pane's visible transcript (the archive is untouched). */
    clear(paneId: string): void {
      clear.run(paneId);
    },
    /** Moves the pane's whole transcript into the archive under `sessionId` (replacing an older copy). */
    archive(paneId: string, sessionId: string): void {
      tx(db, () => {
        dropArchived.run(paneId, sessionId);
        toArchive.run(sessionId, paneId);
        clear.run(paneId);
      });
    },
    /** Replaces the pane's transcript with the archived one of `sessionId` (empty if none) and drops that copy. */
    restore(paneId: string, sessionId: string): void {
      tx(db, () => {
        clear.run(paneId);
        fromArchive.run(paneId, sessionId);
        dropArchived.run(paneId, sessionId);
      });
    },
    /** Deletes archived transcripts of the pane whose session is not in `keep`. */
    pruneArchive(paneId: string, keep: ReadonlySet<string>): void {
      tx(db, () => {
        for (const r of archivedSessions.all(paneId) as Row[]) {
          const s = r['s'] as string;
          if (!keep.has(s)) dropArchived.run(paneId, s);
        }
      });
    },
    count(paneId: string): number {
      return (countStmt.get(paneId) as Row)['c'] as number;
    },
    /** Items with seq > afterSeq, bounded by `limit` (cursor-style). */
    list(paneId: string, afterSeq = 0, limit = 200): TranscriptItem[] {
      return (listStmt.all(paneId, afterSeq, Math.min(limit, maxItems)) as Row[]).map(toItem);
    },
    /** The newest `limit` items with seq < beforeSeq (all earlier items if beforeSeq is omitted), ascending. */
    listBefore(paneId: string, beforeSeq = Number.MAX_SAFE_INTEGER, limit = 200): TranscriptItem[] {
      return (beforeStmt.all(paneId, beforeSeq, Math.min(limit, maxItems)) as Row[]).map(toItem);
    },
  };
}
export type TranscriptRepo = ReturnType<typeof createTranscriptRepo>;
