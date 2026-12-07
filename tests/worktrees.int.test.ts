import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isDirty, repoRoot } from '../src/daemon/git/git.js';
import { createWorktree, pruneOrphans, removeWorktree, slugify, worktreeDirFor, worktreesHome, worktreeStatus, WorktreeError } from '../src/daemon/git/worktrees.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

let base: string;
let repo: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'quadro-wt-'));
  repo = join(base, 'repo');
  mkdirSync(join(repo, 'app'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'app', 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
});

afterEach(() => {
  try {
    git(repo, 'worktree', 'prune');
  } catch {
    /* ignore */
  }
  rmSync(base, { recursive: true, force: true });
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof WorktreeError ? e.code : `other: ${String(e)}`;
  }
  return 'ok';
}

describe('slugify', () => {
  it('folds accents, keeps [a-z0-9-] and caps at 30', () => {
    expect(slugify('Revisão da API — v2!')).toBe('revisao-da-api-v2');
    expect(slugify('***')).toBe('worker');
    expect(slugify('a'.repeat(40)).length).toBe(30);
  });
});

describe('worktrees', () => {
  it('creates a worktree next to the repository, at the project subfolder', async () => {
    const wt = await createWorktree(join(repo, 'app'), 3, 'Fix login');
    expect(wt.branch).toBe('quadro/3-fix-login');
    expect(wt.path).toBe(worktreeDirFor(await repoRoot(repo) as string, 3, 'fix-login'));
    expect(wt.path.startsWith(worktreesHome(wt.repoRoot))).toBe(true);
    expect(wt.subdir).toBe('app');
    expect(wt.base).toBe(git(repo, 'rev-parse', 'HEAD').trim());
    expect(existsSync(join(wt.path, 'app', 'a.txt'))).toBe(true);
  });

  it('adds a suffix when the branch already exists', async () => {
    git(repo, 'branch', 'quadro/3-fix-login');
    const wt = await createWorktree(repo, 3, 'Fix login');
    expect(wt.branch).toBe('quadro/3-fix-login-2');
    expect(wt.subdir).toBe('');
  });

  it('removes a clean worktree and its branch', async () => {
    const wt = await createWorktree(repo, 1, 'clean');
    expect(await removeWorktree(wt, { force: false })).toEqual({ removed: true, branchKept: false });
    expect(existsSync(wt.path)).toBe(false);
    expect(git(repo, 'branch', '--list', wt.branch).trim()).toBe('');
  });

  it('keeps a dirty worktree unless forced', async () => {
    const wt = await createWorktree(repo, 2, 'dirty');
    writeFileSync(join(wt.path, 'new.txt'), 'x');
    expect(await isDirty(wt.path)).toBe(true);
    expect((await worktreeStatus(wt)).dirty).toBe(true);
    expect(await removeWorktree(wt, { force: false })).toEqual({ kept: true, reason: 'dirty' });
    expect(existsSync(wt.path)).toBe(true);
    expect(await removeWorktree(wt, { force: true })).toEqual({ removed: true, branchKept: false });
    expect(existsSync(wt.path)).toBe(false);
  });

  it('keeps a branch with commits beyond the base', async () => {
    const wt = await createWorktree(repo, 4, 'work');
    writeFileSync(join(wt.path, 'b.txt'), 'b');
    git(wt.path, 'add', '.');
    git(wt.path, 'commit', '-q', '-m', 'work');
    expect(await removeWorktree(wt, { force: true })).toEqual({ removed: true, branchKept: true });
    expect(git(repo, 'branch', '--list', wt.branch).trim()).toContain(wt.branch);
  });

  it('refuses paths outside the worktree home', async () => {
    const wt = await createWorktree(repo, 5, 'x');
    expect(await code(removeWorktree({ ...wt, path: repo }, { force: true }))).toBe('BAD_PATH');
    expect(await code(removeWorktree({ ...wt, path: join(worktreesHome(wt.repoRoot), '..', 'other') }, { force: true }))).toBe('BAD_PATH');
    expect(existsSync(repo)).toBe(true);
  });

  it('lists orphan folders without deleting them', async () => {
    const used = await createWorktree(repo, 6, 'used');
    const orphan = await createWorktree(repo, 7, 'orphan');
    expect(await pruneOrphans([repo], [used.path])).toEqual([orphan.path]);
    expect(existsSync(orphan.path)).toBe(true);
  });

  it('fails clearly outside a repository', async () => {
    const plain = join(base, 'plain');
    mkdirSync(plain);
    expect(await code(createWorktree(plain, 1, 'x'))).toBe('NOT_A_REPO');
  });
});
