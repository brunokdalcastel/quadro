import type { DatabaseSync } from 'node:sqlite';

/** Append-only list; index + 1 is the schema version stored in PRAGMA user_version. */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE projects (
    id        TEXT PRIMARY KEY,
    path      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name      TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    is_open   INTEGER NOT NULL DEFAULT 0,
    viewport  TEXT NOT NULL
  );
  CREATE TABLE groups (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    rect       TEXT NOT NULL
  );
  CREATE TABLE panes (
    id            TEXT PRIMARY KEY,
    project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL,
    title         TEXT NOT NULL,
    number        INTEGER NOT NULL,
    rect          TEXT NOT NULL,
    group_id      TEXT REFERENCES groups(id) ON DELETE SET NULL,
    owner_pane_id TEXT,
    created_at    INTEGER NOT NULL,
    config        TEXT NOT NULL,
    UNIQUE (project_id, number)
  );
  CREATE INDEX idx_panes_project ON panes(project_id);
  CREATE TABLE notes (
    pane_id    TEXT PRIMARY KEY REFERENCES panes(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE transcript (
    pane_id TEXT NOT NULL REFERENCES panes(id) ON DELETE CASCADE,
    seq     INTEGER NOT NULL,
    kind    TEXT NOT NULL,
    json    TEXT NOT NULL,
    ts      INTEGER NOT NULL
  );
  CREATE INDEX idx_transcript_pane_seq ON transcript(pane_id, seq);
  CREATE TABLE settings (
    key  TEXT PRIMARY KEY,
    json TEXT NOT NULL
  );
  `,
  // v2 (0.5.0): hidden panes (the project coordinator) and archived coordinator conversations.
  `
  ALTER TABLE panes ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE transcript_archive (
    pane_id    TEXT NOT NULL REFERENCES panes(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    json       TEXT NOT NULL,
    ts         INTEGER NOT NULL
  );
  CREATE INDEX idx_transcript_archive ON transcript_archive(pane_id, session_id, seq);
  `,
  // v3 (0.5.1): `auto` (ask only for risky actions) replaces `ask` as the default; existing agents and the
  // coordinator defaults follow, since `ask` used to be the only default and asked for every command.
  `
  UPDATE panes SET config = json_set(config, '$.permissionMode', 'auto')
    WHERE kind = 'agent' AND json_extract(config, '$.permissionMode') = 'ask';
  UPDATE settings SET json = json_set(json, '$.permissionMode', 'auto')
    WHERE key = 'coordinator.defaults' AND json_extract(json, '$.permissionMode') = 'ask';
  `,
  // v4 (0.7.0): full-text search (contentless FTS5 keyed by the source rowid; snippets are built in JS) and the
  // project event log. Only what people read is indexed: user messages, replies and errors (tool calls and
  // outputs are noise, and turn.end repeats the last reply). Rows that already exist are indexed by the
  // background backfill, from `search.backfill.<source>` down. The sources use implicit rowids, so the database
  // must never be VACUUMed (it could renumber them).
  `
  CREATE VIRTUAL TABLE transcript_fts USING fts5(text, content='', contentless_delete=1,
    tokenize='unicode61 remove_diacritics 2');
  CREATE VIRTUAL TABLE archive_fts USING fts5(text, content='', contentless_delete=1,
    tokenize='unicode61 remove_diacritics 2');
  CREATE VIRTUAL TABLE notes_fts USING fts5(text, content='', contentless_delete=1,
    tokenize='unicode61 remove_diacritics 2');
  CREATE TRIGGER transcript_fts_ai AFTER INSERT ON transcript
    WHEN new.kind IN ('user', 'text', 'error') AND json_extract(new.json, '$.text') IS NOT NULL
    BEGIN INSERT INTO transcript_fts(rowid, text) VALUES (new.rowid, json_extract(new.json, '$.text')); END;
  CREATE TRIGGER transcript_fts_ad AFTER DELETE ON transcript
    BEGIN DELETE FROM transcript_fts WHERE rowid = old.rowid; END;
  CREATE TRIGGER archive_fts_ai AFTER INSERT ON transcript_archive
    WHEN new.kind IN ('user', 'text', 'error') AND json_extract(new.json, '$.text') IS NOT NULL
    BEGIN INSERT INTO archive_fts(rowid, text) VALUES (new.rowid, json_extract(new.json, '$.text')); END;
  CREATE TRIGGER archive_fts_ad AFTER DELETE ON transcript_archive
    BEGIN DELETE FROM archive_fts WHERE rowid = old.rowid; END;
  CREATE TRIGGER notes_fts_ai AFTER INSERT ON notes
    BEGIN INSERT INTO notes_fts(rowid, text) VALUES (new.rowid, new.body); END;
  CREATE TRIGGER notes_fts_au AFTER UPDATE OF body ON notes
    BEGIN
      DELETE FROM notes_fts WHERE rowid = old.rowid;
      INSERT INTO notes_fts(rowid, text) VALUES (new.rowid, new.body);
    END;
  CREATE TRIGGER notes_fts_ad AFTER DELETE ON notes
    BEGIN DELETE FROM notes_fts WHERE rowid = old.rowid; END;
  CREATE TABLE project_events (
    project_id  TEXT NOT NULL,
    ts          INTEGER NOT NULL,
    kind        TEXT NOT NULL,
    pane_id     TEXT,
    pane_number INTEGER,
    pane_title  TEXT,
    team_id     TEXT,
    json        TEXT NOT NULL
  );
  CREATE INDEX idx_project_events ON project_events(project_id, ts);
  INSERT INTO settings (key, json) VALUES ('search.backfill',
    json_object('transcript', (SELECT IFNULL(MAX(rowid), 0) FROM transcript),
                'archive',    (SELECT IFNULL(MAX(rowid), 0) FROM transcript_archive),
                'notes',      (SELECT IFNULL(MAX(rowid), 0) FROM notes)));
  `,
  // v5 (0.10, G5): project memory: facts (≤ 50, 8 KB) and the decision log (append-only, ≤ 500).
  `
  CREATE TABLE project_memory (
    project_id TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('fact', 'decision')),
    id         TEXT NOT NULL,
    ts         INTEGER NOT NULL,
    json       TEXT NOT NULL,
    PRIMARY KEY (project_id, id)
  );
  CREATE INDEX idx_project_memory ON project_memory(project_id, kind, ts);
  `,
  // v6 (0.11, K1/K2): connector catalog (global), DPAPI-encrypted secrets and per-project enablement.
  `
  CREATE TABLE connectors (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE connector_secrets (
    connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    cipher       BLOB NOT NULL,
    PRIMARY KEY (connector_id, name)
  );
  CREATE TABLE project_connectors (
    project_id   TEXT NOT NULL,
    connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, connector_id)
  );
  `,
];

export function currentVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

/** Applies pending migrations, each in its own transaction. Idempotent. */
export function migrate(db: DatabaseSync): number {
  let version = currentVersion(db);
  if (version > MIGRATIONS.length) {
    throw new Error(`Database schema v${version} is newer than this build (v${MIGRATIONS.length})`);
  }
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i] as string);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    version = i + 1;
  }
  return version;
}
