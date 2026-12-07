import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ProjectEvent, ProjectEventKind } from '../../../shared/types.js';

type Row = Record<string, unknown>;

/** Events kept per project; older ones are dropped. */
export const EVENTS_PER_PROJECT = 5000;
/** The excess is trimmed every this many appends to a project (so a project holds at most 5000 + 99). */
const TRIM_EVERY = 100;

export type ProjectEventInput = Omit<ProjectEvent, 'id'>;

export interface ListEventsOptions {
  /** Only events older than this id (pagination: pass the last id of the previous page). */
  before?: number;
  limit?: number;
  paneId?: string;
  teamId?: string;
  kinds?: readonly ProjectEventKind[];
}

export function createEventsRepo(db: DatabaseSync, maxPerProject = EVENTS_PER_PROJECT) {
  const insert = db.prepare(
    'INSERT INTO project_events (project_id, ts, kind, pane_id, pane_number, pane_title, team_id, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const trim = db.prepare(
    `DELETE FROM project_events WHERE project_id = :p AND rowid <= (
       SELECT rowid FROM project_events WHERE project_id = :p ORDER BY rowid DESC LIMIT 1 OFFSET :keep)`,
  );
  const appends = new Map<string, number>();
  const listeners = new Set<(e: ProjectEvent) => void>();

  const toEvent = (r: Row): ProjectEvent => ({
    id: r['rowid'] as number,
    projectId: r['project_id'] as string,
    ts: r['ts'] as number,
    kind: r['kind'] as ProjectEventKind,
    ...(r['pane_id'] !== null && { paneId: r['pane_id'] as string }),
    ...(r['pane_number'] !== null && { paneNumber: r['pane_number'] as number }),
    ...(r['pane_title'] !== null && { paneTitle: r['pane_title'] as string }),
    ...(r['team_id'] !== null && { teamId: r['team_id'] as string }),
    data: JSON.parse(r['json'] as string) as Record<string, unknown>,
  });

  return {
    append(e: ProjectEventInput): ProjectEvent {
      const r = insert.run(e.projectId, e.ts, e.kind, e.paneId ?? null, e.paneNumber ?? null, e.paneTitle ?? null, e.teamId ?? null, JSON.stringify(e.data));
      const n = (appends.get(e.projectId) ?? 0) + 1;
      appends.set(e.projectId, n % TRIM_EVERY);
      if (n % TRIM_EVERY === 0) trim.run({ p: e.projectId, keep: maxPerProject });
      const saved: ProjectEvent = { ...e, id: Number(r.lastInsertRowid) };
      for (const l of listeners) {
        try {
          l(saved);
        } catch {
          /* a listener never breaks the append */
        }
      }
      return saved;
    },
    /** Calls `cb` after every append (the daemon broadcasts `events.appended`). Returns the unsubscribe. */
    onAppend(cb: (e: ProjectEvent) => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /** Newest first. */
    list(projectId: string, opts: ListEventsOptions = {}): ProjectEvent[] {
      const where = ['project_id = ?'];
      const args: SQLInputValue[] = [projectId];
      if (opts.before !== undefined) {
        where.push('rowid < ?');
        args.push(opts.before);
      }
      if (opts.paneId !== undefined) {
        where.push('pane_id = ?');
        args.push(opts.paneId);
      }
      if (opts.teamId !== undefined) {
        where.push('team_id = ?');
        args.push(opts.teamId);
      }
      if (opts.kinds && opts.kinds.length > 0) {
        where.push(`kind IN (${opts.kinds.map(() => '?').join(', ')})`);
        args.push(...opts.kinds);
      }
      const limit = Math.max(1, Math.min(opts.limit ?? 500, 500));
      const sql = `SELECT rowid, * FROM project_events WHERE ${where.join(' AND ')} ORDER BY rowid DESC LIMIT ${limit}`;
      return (db.prepare(sql).all(...args) as Row[]).map(toEvent);
    },
    count(projectId: string): number {
      return (db.prepare('SELECT COUNT(*) AS c FROM project_events WHERE project_id = ?').get(projectId) as Row)['c'] as number;
    },
  };
}
export type EventsRepo = ReturnType<typeof createEventsRepo>;
