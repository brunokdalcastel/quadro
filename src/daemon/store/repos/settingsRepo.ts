import type { DatabaseSync } from 'node:sqlite';

type Row = Record<string, unknown>;

export function createSettingsRepo(db: DatabaseSync) {
  const getStmt = db.prepare('SELECT json FROM settings WHERE key = ?');
  const setStmt = db.prepare(
    'INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json',
  );
  const delStmt = db.prepare('DELETE FROM settings WHERE key = ?');
  return {
    get<T = unknown>(key: string): T | undefined {
      const r = getStmt.get(key) as Row | undefined;
      return r ? (JSON.parse(r['json'] as string) as T) : undefined;
    },
    set(key: string, value: unknown): void {
      setStmt.run(key, JSON.stringify(value));
    },
    delete(key: string): void {
      delStmt.run(key);
    },
  };
}
export type SettingsRepo = ReturnType<typeof createSettingsRepo>;
