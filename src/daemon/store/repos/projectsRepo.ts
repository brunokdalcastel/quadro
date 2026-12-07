import type { DatabaseSync } from 'node:sqlite';
import { basename } from 'node:path';
import { newId } from '../../../shared/ids.js';
import { DEFAULT_VIEWPORT, ProjectSchema, type Project, type Viewport } from '../../../shared/types.js';

type Row = Record<string, unknown>;

function toProject(r: Row): Project {
  return ProjectSchema.parse({
    id: r['id'],
    path: r['path'],
    name: r['name'],
    openedAt: r['opened_at'],
    isOpen: r['is_open'] === 1,
    viewport: JSON.parse(r['viewport'] as string),
  });
}

export function createProjectsRepo(db: DatabaseSync) {
  const byId = db.prepare('SELECT * FROM projects WHERE id = ?');
  const byPath = db.prepare('SELECT * FROM projects WHERE path = ?');
  const insert = db.prepare(
    'INSERT INTO projects (id, path, name, opened_at, is_open, viewport) VALUES (?, ?, ?, ?, 1, ?)',
  );
  const reopen = db.prepare('UPDATE projects SET is_open = 1, opened_at = ? WHERE id = ?');
  const closeStmt = db.prepare('UPDATE projects SET is_open = 0 WHERE id = ?');
  const setViewportStmt = db.prepare('UPDATE projects SET viewport = ? WHERE id = ?');
  const listOpen = db.prepare('SELECT * FROM projects WHERE is_open = 1 ORDER BY opened_at ASC');
  const listRecent = db.prepare('SELECT * FROM projects ORDER BY opened_at DESC LIMIT ?');

  const repo = {
    get(id: string): Project | undefined {
      const r = byId.get(id) as Row | undefined;
      return r ? toProject(r) : undefined;
    },
    /** Creates the project or re-opens an existing one with the same path. */
    open(path: string, now = Date.now()): Project {
      const existing = byPath.get(path) as Row | undefined;
      if (existing) {
        reopen.run(now, existing['id'] as string);
      } else {
        insert.run(newId('prj'), path, basename(path) || path, now, JSON.stringify(DEFAULT_VIEWPORT));
      }
      return toProject(byPath.get(path) as Row);
    },
    close(id: string): Project | undefined {
      closeStmt.run(id);
      return repo.get(id);
    },
    setViewport(id: string, viewport: Viewport): void {
      setViewportStmt.run(JSON.stringify(viewport), id);
    },
    listOpen(): Project[] {
      return (listOpen.all() as Row[]).map(toProject);
    },
    recent(limit = 20): Project[] {
      return (listRecent.all(limit) as Row[]).map(toProject);
    },
  };
  return repo;
}
export type ProjectsRepo = ReturnType<typeof createProjectsRepo>;
