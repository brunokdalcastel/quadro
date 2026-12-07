import type { DatabaseSync } from 'node:sqlite';
import { newId } from '../../../shared/ids.js';
import { PaneSchema, type CreatePane, type Pane, type Rect } from '../../../shared/types.js';
import { tx } from '../db.js';

type Row = Record<string, unknown>;

/** Smallest integer >= 1 not present in `used`. */
export function nextFreeNumber(used: Iterable<number>): number {
  const set = new Set(used);
  let n = 1;
  while (set.has(n)) n++;
  return n;
}

function toPane(r: Row): Pane {
  return PaneSchema.parse({
    id: r['id'],
    projectId: r['project_id'],
    kind: r['kind'],
    title: r['title'],
    number: r['number'],
    rect: JSON.parse(r['rect'] as string),
    groupId: r['group_id'] ?? undefined,
    ownerPaneId: r['owner_pane_id'] ?? undefined,
    createdAt: r['created_at'],
    config: JSON.parse(r['config'] as string),
    ...(r['hidden'] ? { hidden: true } : {}),
  });
}

export interface PaneUpdate {
  title?: string;
  rect?: Rect;
  groupId?: string | null;
  /** Already validated for the pane's kind; replaces the stored config. */
  config?: Record<string, unknown>;
}

export function createPanesRepo(db: DatabaseSync) {
  const byId = db.prepare('SELECT * FROM panes WHERE id = ?');
  const byProject = db.prepare('SELECT * FROM panes WHERE project_id = ? ORDER BY number');
  const byGroup = db.prepare('SELECT * FROM panes WHERE group_id = ? ORDER BY number');
  const numbers = db.prepare('SELECT number FROM panes WHERE project_id = ?');
  const insert = db.prepare(
    `INSERT INTO panes (id, project_id, kind, title, number, rect, group_id, owner_pane_id, created_at, config, hidden)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateStmt = db.prepare('UPDATE panes SET title = ?, rect = ?, group_id = ?, config = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM panes WHERE id = ?');

  const repo = {
    get(id: string): Pane | undefined {
      const r = byId.get(id) as Row | undefined;
      return r ? toPane(r) : undefined;
    },
    listByProject(projectId: string): Pane[] {
      return (byProject.all(projectId) as Row[]).map(toPane);
    },
    /** Panes shown on the canvas (everything but the hidden project coordinator). */
    listVisible(projectId: string): Pane[] {
      return repo.listByProject(projectId).filter((p) => !p.hidden);
    },
    listByGroup(groupId: string): Pane[] {
      return (byGroup.all(groupId) as Row[]).map(toPane);
    },
    /**
     * `hidden` panes (the project coordinator) take number 0, so they never use up a visible pane number;
     * the UNIQUE(project_id, number) constraint then also keeps them to one per project.
     */
    create(input: CreatePane, now = Date.now(), opts: { hidden?: boolean } = {}): Pane {
      return tx(db, () => {
        const used = (numbers.all(input.projectId) as Row[]).map((r) => r['number'] as number);
        const number = opts.hidden ? 0 : nextFreeNumber(used);
        const id = newId('pane');
        insert.run(
          id,
          input.projectId,
          input.kind,
          input.title ?? `${input.kind} ${number}`,
          number,
          JSON.stringify(input.rect),
          input.groupId ?? null,
          input.ownerPaneId ?? null,
          now,
          JSON.stringify(input.config),
          opts.hidden ? 1 : 0,
        );
        return repo.get(id) as Pane;
      });
    },
    update(id: string, patch: PaneUpdate): Pane | undefined {
      const cur = repo.get(id);
      if (!cur) return undefined;
      const groupId = patch.groupId === undefined ? (cur.groupId ?? null) : patch.groupId;
      updateStmt.run(
        patch.title ?? cur.title,
        JSON.stringify(patch.rect ?? cur.rect),
        groupId,
        JSON.stringify(patch.config ?? cur.config),
        id,
      );
      return repo.get(id);
    },
    delete(id: string): boolean {
      return Number(del.run(id).changes) > 0;
    },
  };
  return repo;
}
export type PanesRepo = ReturnType<typeof createPanesRepo>;
