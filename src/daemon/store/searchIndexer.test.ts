import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from './migrations.js';
import { createStore } from './index.js';
import { BACKFILL_KEY, SearchIndexer } from './searchIndexer.js';

const R = '{"x":0,"y":0,"w":1,"h":1}';

/** A v3 database (0.6) with a project, an agent with `n` transcript items, an archived conversation and a note. */
function v3db(n: number): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN');
  for (const m of MIGRATIONS.slice(0, 3)) db.exec(m);
  db.exec('PRAGMA user_version = 3');
  db.exec('COMMIT');
  db.exec(`INSERT INTO projects VALUES ('p', 'C:/x', 'x', 1, 1, '{"x":0,"y":0,"zoom":1}')`);
  db.exec(`INSERT INTO panes (id, project_id, kind, title, number, rect, created_at, config) VALUES
    ('a', 'p', 'agent', 'Dev', 1, '${R}', 1, '{"agent":"claude","role":"solo","permissionMode":"auto"}'),
    ('n', 'p', 'note', 'Nota', 2, '${R}', 1, '{}')`);
  const ins = db.prepare('INSERT INTO transcript (pane_id, seq, kind, json, ts) VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 1; i <= n; i++) {
    const kind = i % 4 === 0 ? 'tool.end' : 'text';
    ins.run('a', i, kind, JSON.stringify({ text: `item ${i} ${i === 1 ? 'primeiríssimo' : 'comum'}` }), i);
  }
  db.exec('COMMIT');
  db.exec(`INSERT INTO transcript_archive VALUES ('a', 's1', 1, 'user', '{"text":"pergunta arquivada"}', 5)`);
  db.exec(`INSERT INTO notes VALUES ('n', 'anotação antiga', 7)`);
  return db;
}

describe('migration v4 + search backfill', () => {
  it('records where the backfill starts and indexes the old history in batches', () => {
    const db = v3db(1500);
    expect(migrate(db)).toBe(MIGRATIONS.length);
    const store = createStore(db);
    expect(store.settings.get(BACKFILL_KEY)).toEqual({ transcript: 1500, archive: 1, notes: 1 });
    // nothing old is searchable before the backfill; new rows are (triggers)
    expect(store.search.search('p', 'primeirissimo')).toEqual([]);
    store.transcript.append('a', [{ kind: 'text', text: 'novíssimo' }], 9999);
    expect(store.search.search('p', 'novissimo')).toHaveLength(1);

    const ix = new SearchIndexer(db, store.settings, 1000);
    // 1125 text items (every 4th is a tool output), 1 archived, 1 note
    expect(ix.status()).toEqual({ pending: true, done: 0, total: 1127 });
    let steps = 0;
    while (ix.step()) steps++;
    expect(steps).toBe(4);
    expect(ix.status()).toEqual({ pending: false, done: 1127, total: 1127 });
    expect(store.settings.get(BACKFILL_KEY)).toBeUndefined();
    // automerge was off during the backfill and is back to the default
    const cfg = (t: string) => Object.fromEntries((db.prepare(`SELECT k, v FROM ${t}_config`).all() as { k: string; v: number }[]).map((r) => [r.k, r.v]));
    for (const t of ['transcript_fts', 'archive_fts', 'notes_fts']) expect(cfg(t)).toMatchObject({ automerge: 4, crisismerge: 16 });

    expect(store.search.search('p', 'primeirissimo')).toEqual([expect.objectContaining({ seq: 1, source: 'transcript' })]);
    expect(store.search.search('p', 'arquivada')).toEqual([expect.objectContaining({ source: 'archive', sessionId: 's1' })]);
    expect(store.search.search('p', 'anotacao')).toEqual([expect.objectContaining({ source: 'note', paneId: 'n' })]);
    expect(store.search.search('p', 'item 4')).toEqual([]); // tool output: not indexed
    expect(store.search.search('p', 'novissimo')).toHaveLength(1); // not duplicated
  });

  it('resumes from the saved cursor after a restart and never indexes a row twice', () => {
    const db = v3db(300);
    migrate(db);
    const store = createStore(db);
    new SearchIndexer(db, store.settings, 100).step();
    const saved = store.settings.get<{ transcript: number }>(BACKFILL_KEY);
    expect(saved?.transcript).toBeGreaterThan(0);
    // a new daemon picks up the cursor
    const ix = new SearchIndexer(db, store.settings, 100);
    while (ix.step()) {
      /* drain */
    }
    // the highest rowid is re-used after the newest row is deleted; indexing it again must not duplicate it
    const ftsRows = () => (db.prepare("SELECT COUNT(*) AS c FROM transcript_fts WHERE transcript_fts MATCH 'comum'").get() as { c: number }).c;
    const before = ftsRows();
    expect(before).toBe(224); // 225 text items minus "primeiríssimo"
    store.settings.set(BACKFILL_KEY, { transcript: 300 });
    const again = new SearchIndexer(db, store.settings, 100);
    while (again.step()) {
      /* drain */
    }
    expect(ftsRows()).toBe(before);
  });

  it('runs in the background, yielding between batches', async () => {
    const db = v3db(3000);
    migrate(db);
    const store = createStore(db);
    const ix = new SearchIndexer(db, store.settings, 500);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const run = ix.start();
    expect(ix.start()).toBe(run);
    await run;
    clearInterval(timer);
    expect(ix.status().pending).toBe(false);
    expect(store.search.search('p', 'comum').length).toBeGreaterThan(0);
    expect(ticks).toBeGreaterThan(0);
  });

  it('a fresh database has nothing to backfill', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    const store = createStore(db);
    const ix = new SearchIndexer(db, store.settings);
    expect(ix.status()).toEqual({ pending: false, done: 0, total: 0 });
    expect(ix.step()).toBe(false);
    expect(store.settings.get(BACKFILL_KEY)).toBeUndefined();
  });
});
