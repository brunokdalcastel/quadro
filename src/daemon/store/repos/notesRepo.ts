import type { DatabaseSync } from 'node:sqlite';
import type { Note } from '../../../shared/types.js';

type Row = Record<string, unknown>;

export function createNotesRepo(db: DatabaseSync) {
  const getStmt = db.prepare('SELECT body, updated_at FROM notes WHERE pane_id = ?');
  const upsert = db.prepare(
    `INSERT INTO notes (pane_id, body, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(pane_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
  );
  return {
    get(paneId: string): Note {
      const r = getStmt.get(paneId) as Row | undefined;
      return r ? { body: r['body'] as string, updatedAt: r['updated_at'] as number } : { body: '', updatedAt: 0 };
    },
    save(paneId: string, body: string, now = Date.now()): Note {
      upsert.run(paneId, body, now);
      return { body, updatedAt: now };
    },
  };
}
export type NotesRepo = ReturnType<typeof createNotesRepo>;
