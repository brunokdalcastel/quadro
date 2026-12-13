import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { byteLength, MAX_DECISIONS, MAX_FACTS, MAX_FACTS_BYTES, type MemoryDecision, type MemoryFact } from '../../../shared/projectMemory.js';

export class MemoryLimitError extends Error {}

/** Project memory (0.10, G5): facts within 50 items / 8 KB, decisions append-only keeping the newest 500. */
export function createMemoryRepo(db: DatabaseSync, maxDecisions = MAX_DECISIONS) {
  const listKind = db.prepare('SELECT json FROM project_memory WHERE project_id = ? AND kind = ? ORDER BY ts, rowid');
  const insert = db.prepare('INSERT INTO project_memory (project_id, kind, id, ts, json) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare("UPDATE project_memory SET json = ? WHERE project_id = ? AND id = ? AND kind = 'fact'");
  const remove = db.prepare("DELETE FROM project_memory WHERE project_id = ? AND id = ? AND kind = 'fact'");
  const trim = db.prepare(
    `DELETE FROM project_memory WHERE project_id = :p AND kind = 'decision' AND rowid IN (
       SELECT rowid FROM project_memory WHERE project_id = :p AND kind = 'decision' ORDER BY ts DESC, rowid DESC LIMIT -1 OFFSET :keep)`,
  );
  const dropProject = db.prepare('DELETE FROM project_memory WHERE project_id = ?');

  const facts = (projectId: string): MemoryFact[] => (listKind.all(projectId, 'fact') as { json: string }[]).map((r) => JSON.parse(r.json) as MemoryFact);
  const decisions = (projectId: string): MemoryDecision[] => (listKind.all(projectId, 'decision') as { json: string }[]).map((r) => JSON.parse(r.json) as MemoryDecision);
  const checkFacts = (list: { text: string }[]): void => {
    if (list.length > MAX_FACTS) throw new MemoryLimitError(`the project memory keeps at most ${MAX_FACTS} facts; ask the user to remove one in Quadro's settings`);
    const bytes = list.reduce((n, f) => n + byteLength(f.text), 0);
    if (bytes > MAX_FACTS_BYTES) throw new MemoryLimitError(`the project facts would take ${bytes} bytes, the limit is ${MAX_FACTS_BYTES}; write a shorter fact or ask the user to remove one`);
  };

  return {
    facts,
    decisions,
    addFact(projectId: string, text: string, by: string, ts: number): MemoryFact {
      const t = text.trim();
      if (t === '') throw new MemoryLimitError('empty fact');
      const list = facts(projectId);
      checkFacts([...list, { text: t }]);
      const f: MemoryFact = { id: randomUUID(), text: t, ts, by };
      insert.run(projectId, 'fact', f.id, ts, JSON.stringify(f));
      return f;
    },
    updateFact(projectId: string, id: string, text: string): MemoryFact | undefined {
      const list = facts(projectId);
      const cur = list.find((f) => f.id === id);
      if (!cur) return undefined;
      const t = text.trim();
      if (t === '') throw new MemoryLimitError('empty fact');
      checkFacts(list.map((f) => (f.id === id ? { text: t } : f)));
      const next = { ...cur, text: t };
      update.run(JSON.stringify(next), projectId, id);
      return next;
    },
    deleteFact(projectId: string, id: string): boolean {
      return Number(remove.run(projectId, id).changes) > 0;
    },
    addDecision(projectId: string, d: Omit<MemoryDecision, 'id'>): MemoryDecision {
      const saved: MemoryDecision = { id: randomUUID(), ...d };
      insert.run(projectId, 'decision', saved.id, d.ts, JSON.stringify(saved));
      trim.run({ p: projectId, keep: maxDecisions });
      return saved;
    },
    forgetProject(projectId: string): void {
      dropProject.run(projectId);
    },
  };
}
export type MemoryRepo = ReturnType<typeof createMemoryRepo>;
