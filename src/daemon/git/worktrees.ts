import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Worktree } from '../../shared/types.js';
import { gitAvailable, headSha, isDirty, repoRoot, runGit } from './git.js';

export type WorktreeErrorCode = 'NOT_A_REPO' | 'GIT_MISSING' | 'NO_COMMITS' | 'GIT_FAILED' | 'BAD_PATH';

export class WorktreeError extends Error {
  constructor(
    readonly code: WorktreeErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const SLUG_MAX = 30;
const MAX_SUFFIX = 50;

/** `[a-z0-9-]`, at most 30 characters, accents folded; `worker` when nothing is left. */
export function slugify(title: string): string {
  const s = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
  return s === '' ? 'worker' : s;
}

/** Folder that holds every worktree of a repository: next to it, outside the project tree. */
export function worktreesHome(root: string): string {
  return join(dirname(root), '.quadro-worktrees', basename(root));
}

export function worktreeDirFor(root: string, n: number, slug: string): string {
  return join(worktreesHome(root), `${n}-${slug}`);
}

/** True when `path` is a folder strictly inside the repository's worktree home. */
export function isInsideWorktreeHome(root: string, path: string): boolean {
  const rel = relative(worktreesHome(root), resolve(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function assertInside(wt: Worktree): void {
  if (!isInsideWorktreeHome(wt.repoRoot, wt.path)) throw new WorktreeError('BAD_PATH', `refusing to touch ${wt.path}: not a Quadro worktree`);
}

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

async function branchExists(root: string, branch: string): Promise<boolean> {
  const r = await runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root });
  return r.code === 0;
}

/** Creates `quadro/<n>-<slug>` from the project's HEAD in a new worktree next to the repository. */
export async function createWorktree(projectPath: string, n: number, title: string): Promise<Worktree> {
  if (!(await gitAvailable())) throw new WorktreeError('GIT_MISSING', 'git not found');
  const root = await repoRoot(projectPath);
  if (!root) throw new WorktreeError('NOT_A_REPO', 'project is not a git repository');
  const base = await headSha(root);
  if (!base) throw new WorktreeError('NO_COMMITS', 'the git repository has no commits yet');
  const rel = relative(root, resolve(projectPath));
  const subdir = rel.startsWith('..') || isAbsolute(rel) ? '' : rel;
  const slug = slugify(title);

  for (let i = 1; i <= MAX_SUFFIX; i++) {
    const name = i === 1 ? `${n}-${slug}` : `${n}-${slug}-${i}`;
    const branch = `quadro/${name}`;
    const path = join(worktreesHome(root), name);
    if (existsSync(path) || (await branchExists(root, branch))) continue;
    const r = await runGit(['worktree', 'add', '-b', branch, path, base], { cwd: root, timeoutMs: 60_000 });
    if (r.code !== 0) throw new WorktreeError('GIT_FAILED', `git worktree add failed: ${r.stderr.trim() || `exit ${r.code}`}`);
    return { path, branch, base, repoRoot: root, subdir };
  }
  throw new WorktreeError('GIT_FAILED', `no free branch name for quadro/${n}-${slug}`);
}

/** Commits on the worker's branch that are not in its base; undefined when git cannot tell. */
async function commitsAhead(wt: Worktree): Promise<number | undefined> {
  const r = await runGit(['rev-list', '--count', `${wt.base}..refs/heads/${wt.branch}`], { cwd: wt.repoRoot });
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isInteger(n) ? n : undefined;
}

export type RemoveResult = { removed: true; branchKept: boolean } | { kept: true; reason: 'dirty' };

/**
 * Removes the worktree. Without `force` a dirty worktree is kept. The branch is deleted only when it has no commits
 * beyond the base (the lead may not have merged it yet).
 */
export async function removeWorktree(wt: Worktree, opts: { force: boolean }): Promise<RemoveResult> {
  assertInside(wt);
  if (existsSync(wt.path)) {
    if (!opts.force && (await isDirty(wt.path))) return { kept: true, reason: 'dirty' };
    const r = await runGit(['worktree', 'remove', ...(opts.force ? ['--force'] : []), wt.path], { cwd: wt.repoRoot, timeoutMs: 60_000 });
    if (r.code !== 0) {
      if (!opts.force) return { kept: true, reason: 'dirty' };
      throw new WorktreeError('GIT_FAILED', `git worktree remove failed: ${r.stderr.trim() || `exit ${r.code}`}`);
    }
  } else {
    await runGit(['worktree', 'prune'], { cwd: wt.repoRoot });
  }
  let branchKept = true;
  if ((await commitsAhead(wt)) === 0) {
    const d = await runGit(['branch', '-D', wt.branch], { cwd: wt.repoRoot });
    branchKept = d.code !== 0;
  }
  return { removed: true, branchKept };
}

export interface WorktreeStatus {
  dirty: boolean;
  path: string;
  branch: string;
}

/** Whether closing the pane would lose uncommitted work. A missing folder is clean. */
export async function worktreeStatus(wt: Worktree): Promise<WorktreeStatus> {
  assertInside(wt);
  const dirty = existsSync(wt.path) ? await isDirty(wt.path).catch(() => true) : false;
  return { dirty, path: wt.path, branch: wt.branch };
}

/**
 * Runs `git worktree prune` in each project's repository and lists the folders under its worktree home that no
 * pane uses. Nothing is deleted: the caller only logs them.
 */
export async function pruneOrphans(projectPaths: string[], usedPaths: string[]): Promise<string[]> {
  if (!(await gitAvailable())) return [];
  const roots: string[] = [];
  for (const p of projectPaths) {
    if (!existsSync(p)) continue;
    const root = await repoRoot(p);
    if (root && !roots.some((r) => samePath(r, root))) roots.push(root);
  }
  const orphans: string[] = [];
  for (const root of roots) {
    await runGit(['worktree', 'prune'], { cwd: root });
    const home = worktreesHome(root);
    let names: string[] = [];
    try {
      names = readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(home, name);
      if (!usedPaths.some((u) => samePath(u, path))) orphans.push(path);
    }
  }
  return orphans;
}
