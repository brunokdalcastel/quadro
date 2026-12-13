import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { tx } from './db.js';
import type { SettingsRepo } from './repos/settingsRepo.js';

/** Settings key written by migration v4: per source, the highest rowid still to index (0 = done). */
export const BACKFILL_KEY = 'search.backfill';
const SOURCES = ['transcript', 'archive', 'notes'] as const;
type Source = (typeof SOURCES)[number];
type Cursors = Partial<Record<Source, number>>;
type Row = Record<string, unknown>;
const FTS: Record<Source, string> = { transcript: 'transcript_fts', archive: 'archive_fts', notes: 'notes_fts' };
/** Pages of FTS segment merging after each batch (bounded work instead of automerge's occasional big merges). */
const MERGE_PAGES = 200;

export interface IndexerStatus {
  pending: boolean;
  done: number;
  total: number;
}

/**
 * Indexes the rows that existed before migration v4, newest first, in batches with a macrotask between them so
 * the daemon keeps answering. Rows written later are indexed by the triggers. Re-indexing a row is harmless
 * (each one is deleted from the index before it is added), which covers a rowid reused after the newest rows
 * were deleted. While a source is backfilled its FTS automerge is off and each batch merges a bounded number of
 * pages: with automerge, 200 thousand rows stalled the loop for up to 660 ms in one batch (157 ms this way).
 */
export class SearchIndexer {
  private readonly cursors: Cursors;
  private readonly total: number;
  private done = 0;
  private running: Promise<void> | undefined;
  private stopped = false;
  private readonly select: Record<Source, StatementSync>;
  private readonly del: Record<Source, StatementSync>;
  private readonly ins: Record<Source, StatementSync>;
  private readonly merge: Record<Source, StatementSync>;
  private readonly tuned = new Set<Source>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly settings: SettingsRepo,
    private readonly batch = 250,
  ) {
    const saved = settings.get<Cursors>(BACKFILL_KEY) ?? {};
    this.cursors = Object.fromEntries(SOURCES.map((s) => [s, Math.max(0, Number(saved[s]) || 0)])) as Cursors;
    const textSql: Record<Source, string> = {
      transcript: `SELECT rowid, json_extract(json, '$.text') AS text FROM transcript
                    WHERE rowid <= ? AND kind IN ('user', 'text', 'error') ORDER BY rowid DESC LIMIT ?`,
      archive: `SELECT rowid, json_extract(json, '$.text') AS text FROM transcript_archive
                 WHERE rowid <= ? AND kind IN ('user', 'text', 'error') ORDER BY rowid DESC LIMIT ?`,
      notes: 'SELECT rowid, body AS text FROM notes WHERE rowid <= ? ORDER BY rowid DESC LIMIT ?',
    };
    const table: Record<Source, string> = { transcript: 'transcript', archive: 'transcript_archive', notes: 'notes' };
    this.select = mapSources((s) => db.prepare(textSql[s]));
    // FTS5 writes can leave the connection's last insert rowid at an internal segment id above 2^53, which
    // node:sqlite refuses to return as a number from run(): read it as a BigInt (the value itself is unused).
    const write = (sql: string) => {
      const st = db.prepare(sql);
      st.setReadBigInts(true);
      return st;
    };
    this.del = mapSources((s) => write(`DELETE FROM ${FTS[s]} WHERE rowid = ?`));
    this.ins = mapSources((s) => write(`INSERT INTO ${FTS[s]}(rowid, text) VALUES (?, ?)`));
    this.merge = mapSources((s) => write(`INSERT INTO ${FTS[s]}(${FTS[s]}, rank) VALUES ('merge', ${MERGE_PAGES})`));
    const indexed = (s: Source) => (s === 'notes' ? '' : ` AND kind IN ('user', 'text', 'error')`);
    const count = mapSources((s) => db.prepare(`SELECT COUNT(*) AS c FROM ${table[s]} WHERE rowid <= ?${indexed(s)}`));
    this.total = SOURCES.reduce((n, s) => n + (this.cursors[s] ? ((count[s].get(this.cursors[s] as number) as Row)['c'] as number) : 0), 0);
  }

  status(): IndexerStatus {
    const pending = SOURCES.some((s) => (this.cursors[s] ?? 0) > 0);
    return { pending, done: pending ? Math.min(this.done, this.total) : this.total, total: this.total };
  }

  /** Starts (or returns) the background run; resolves when every source is done or `stop()` was called. */
  start(): Promise<void> {
    this.running ??= this.run();
    return this.running;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Indexes one batch of the first unfinished source. Returns false when nothing is left. */
  step(): boolean {
    const source = SOURCES.find((s) => (this.cursors[s] ?? 0) > 0);
    if (!source) {
      if (this.settings.get(BACKFILL_KEY) !== undefined) this.settings.delete(BACKFILL_KEY);
      return false;
    }
    tx(this.db, () => {
      if (!this.tuned.has(source)) {
        this.setMerging(source, 'backfill');
        this.tuned.add(source);
      }
      const rows = this.select[source].all(this.cursors[source] as number, this.batch) as Row[];
      for (const r of rows) {
        const id = r['rowid'] as number;
        this.del[source].run(id);
        if (typeof r['text'] === 'string') this.ins[source].run(id, r['text']);
      }
      const last = rows.at(-1);
      // fewer rows than a batch: nothing older is left
      this.cursors[source] = rows.length < this.batch || !last ? 0 : (last['rowid'] as number) - 1;
      this.done += rows.length;
      this.merge[source].run();
      if (this.cursors[source] === 0) this.setMerging(source, 'default');
      this.settings.set(BACKFILL_KEY, this.cursors);
    });
    return true;
  }

  /** FTS5 merge settings: off with a high crisis level while backfilling, SQLite's defaults (4 / 16) after. */
  private setMerging(source: Source, mode: 'backfill' | 'default'): void {
    const t = FTS[source];
    const [auto, crisis] = mode === 'backfill' ? [0, 64] : [4, 16];
    this.db.exec(`INSERT INTO ${t}(${t}, rank) VALUES ('automerge', ${auto}); INSERT INTO ${t}(${t}, rank) VALUES ('crisismerge', ${crisis});`);
  }

  private async run(): Promise<void> {
    while (!this.stopped && this.step()) await new Promise((r) => setImmediate(r));
  }
}

function mapSources<T>(fn: (s: Source) => T): Record<Source, T> {
  return Object.fromEntries(SOURCES.map((s) => [s, fn(s)])) as Record<Source, T>;
}
