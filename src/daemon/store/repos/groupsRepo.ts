import type { DatabaseSync } from 'node:sqlite';
import { newId } from '../../../shared/ids.js';
import { GroupSchema, type Group, type Rect } from '../../../shared/types.js';

type Row = Record<string, unknown>;

function toGroup(r: Row): Group {
  return GroupSchema.parse({
    id: r['id'],
    projectId: r['project_id'],
    title: r['title'],
    rect: JSON.parse(r['rect'] as string),
  });
}

export function createGroupsRepo(db: DatabaseSync) {
  const byId = db.prepare('SELECT * FROM groups WHERE id = ?');
  const byProject = db.prepare('SELECT * FROM groups WHERE project_id = ? ORDER BY rowid');
  const insert = db.prepare('INSERT INTO groups (id, project_id, title, rect) VALUES (?, ?, ?, ?)');
  const updateStmt = db.prepare('UPDATE groups SET title = ?, rect = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM groups WHERE id = ?');

  const repo = {
    get(id: string): Group | undefined {
      const r = byId.get(id) as Row | undefined;
      return r ? toGroup(r) : undefined;
    },
    listByProject(projectId: string): Group[] {
      return (byProject.all(projectId) as Row[]).map(toGroup);
    },
    create(projectId: string, title: string, rect: Rect): Group {
      const id = newId('grp');
      insert.run(id, projectId, title, JSON.stringify(rect));
      return repo.get(id) as Group;
    },
    update(id: string, patch: { title?: string; rect?: Rect }): Group | undefined {
      const cur = repo.get(id);
      if (!cur) return undefined;
      updateStmt.run(patch.title ?? cur.title, JSON.stringify(patch.rect ?? cur.rect), id);
      return repo.get(id);
    },
    delete(id: string): boolean {
      return Number(del.run(id).changes) > 0;
    },
  };
  return repo;
}
export type GroupsRepo = ReturnType<typeof createGroupsRepo>;
