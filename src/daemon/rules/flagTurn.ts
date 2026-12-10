import type { AgentManager } from '../agents/agentManager.js';
import { changesFor, targetFor, type ChangesResult, type ChangesTarget, type TurnSnapshot } from '../git/changes.js';
import type { Logger } from '../log.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { isReadOnlyRole, type Pane } from '../../shared/types.js';
import { matchesProtected } from './matchProtected.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;
type Group = { name: string; paths: string[] };

export interface TurnFlag {
  ts: number;
  rule: string;
  paths: string[];
}

const KEEP_FLAGS = 20;
const MAX_PATHS = 50;

/** The files of the diff that fall in a protected group, grouped by rule (the first rule that matches a file wins). */
export function protectedChanges(files: readonly { path: string }[], groups: readonly Group[]): { rule: string; paths: string[] }[] {
  const byRule = new Map<string, string[]>();
  for (const f of files) {
    const hit = matchesProtected(f.path, groups);
    if (!hit) continue;
    const list = byRule.get(hit.name) ?? [];
    list.push(f.path);
    byRule.set(hit.name, list);
  }
  return [...byRule].map(([rule, paths]) => ({ rule, paths }));
}

/** The flags raised for each pane (last 20): the command receipt reads them to call a green run suspicious. */
export class TurnFlags {
  private readonly byPane = new Map<string, TurnFlag[]>();

  add(paneId: string, flag: TurnFlag): void {
    const list = [...(this.byPane.get(paneId) ?? []), flag];
    this.byPane.set(paneId, list.slice(-KEEP_FLAGS));
  }

  list(paneId: string): TurnFlag[] {
    return this.byPane.get(paneId) ?? [];
  }

  /** Flags raised since `ts` (inclusive). */
  since(paneId: string, ts: number): TurnFlag[] {
    return this.list(paneId).filter((f) => f.ts >= ts);
  }

  forget(paneId: string): void {
    this.byPane.delete(paneId);
  }
}

/** Diff paths are relative to the git working dir; the rules are relative to the agent's cwd (a subfolder in a worktree). */
export function relativeToSubdir(path: string, subdir: string): string | undefined {
  const sub = subdir.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (sub === '') return path;
  return path.startsWith(`${sub}/`) ? path.slice(sub.length + 1) : undefined;
}

export interface TurnFlaggerDeps {
  store: Store;
  agents: Pick<AgentManager, 'inject' | 'guardedGroups'>;
  log: Logger;
  flags: TurnFlags;
  /** The turn snapshot of the pane (taken when the turn began). */
  snapshotFor: (paneId: string) => TurnSnapshot | undefined;
  /** Test seam. */
  changes?: (t: ChangesTarget) => Promise<ChangesResult>;
  now?: () => number;
}

/**
 * End-of-turn check (M3): looks at what the worker changed and flags edits to protected paths the pre-edit guard did
 * not stop (scripts, Codex, a bypass). Does nothing without git.
 */
export class TurnFlagger {
  /** `rule\0path` of the paths flagged and still protected-and-changed at the last check, so a later turn does not repeat them. */
  private readonly standing = new Map<string, Set<string>>();

  constructor(private readonly d: TurnFlaggerDeps) {}

  forget(paneId: string): void {
    this.standing.delete(paneId);
    this.d.flags.forget(paneId);
  }

  /** Call synchronously on `turn.end`, before the snapshot of the next turn can replace this one. Never throws. */
  onTurnEnd(paneId: string): Promise<void> {
    const pane = this.d.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent' || pane.config.role !== 'worker' || isReadOnlyRole(pane.config.workerRole)) return Promise.resolve();
    const snapshot = this.d.snapshotFor(paneId);
    return this.check(pane, snapshot).catch((err: unknown) => {
      this.d.log.warn('turn flag check failed', { paneId, err: err instanceof Error ? err.message : String(err) });
    });
  }

  private async check(pane: AgentPane, snapshot: TurnSnapshot | undefined): Promise<void> {
    const groups = this.d.agents.guardedGroups(pane);
    if (groups.length === 0) return;
    const project = this.d.store.projects.get(pane.projectId);
    if (!project) return;
    const target = targetFor(project.path, pane.config.worktree, snapshot);
    const result = await (this.d.changes ?? changesFor)(target);
    if (result.mode === 'none') return;
    const subdir = pane.config.worktree?.subdir ?? '';
    const files = result.files.flatMap((f) => {
      const rel = pane.config.worktree ? relativeToSubdir(f.path, subdir) : f.path;
      return rel === undefined ? [] : [{ path: rel }];
    });
    const hits = protectedChanges(files, groups);
    const before = this.standing.get(pane.id) ?? new Set<string>();
    const now = new Set<string>();
    const ts = (this.d.now ?? Date.now)();
    for (const h of hits) {
      const fresh = h.paths.filter((p) => !before.has(`${h.rule}\0${p}`));
      for (const p of h.paths) now.add(`${h.rule}\0${p}`);
      if (fresh.length === 0) continue;
      const paths = fresh.slice(0, MAX_PATHS);
      this.d.agents.inject(pane.id, { type: 'guard.flag', rule: h.rule, paths });
      tryRecordEvent(this.d.store, this.d.log, pane, 'rule.flagged', { rule: h.rule, paths }, ts);
      this.d.flags.add(pane.id, { ts, rule: h.rule, paths });
      this.d.log.info('protected path edited', { paneId: pane.id, rule: h.rule, count: paths.length });
    }
    this.standing.set(pane.id, now);
  }
}

