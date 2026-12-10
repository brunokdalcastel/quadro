import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changesFor, ChangesError, revertFile, safePath, takeSnapshot, targetFor, TurnSnapshots } from '../src/daemon/git/changes.js';
import { createWorktree } from '../src/daemon/git/worktrees.js';
import { DIFF_FILE_CAP } from '../src/shared/diff.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

let base: string;
let repo: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'quadro-ch-'));
  repo = join(base, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'src', 'a.txt'), 'one\ntwo\n');
  writeFileSync(join(repo, 'b.txt'), 'bee\n');
  writeFileSync(join(repo, '.gitignore'), 'ignored/\n');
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

const summary = (files: { path: string; status: string }[]): string[] => files.map((f) => `${f.status} ${f.path}`);

async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof ChangesError ? e.message : `other: ${String(e)}`;
  }
  return 'ok';
}

describe('worktree mode', () => {
  it('lists M/A/D since the base and reverts each kind', async () => {
    const wt = await createWorktree(repo, 1, 'Worker');
    writeFileSync(join(wt.path, 'src', 'a.txt'), 'one\nTWO\n');
    unlinkSync(join(wt.path, 'b.txt'));
    writeFileSync(join(wt.path, 'new.txt'), 'fresh\n');
    mkdirSync(join(wt.path, 'ignored'));
    writeFileSync(join(wt.path, 'ignored', 'x.txt'), 'no\n');

    const t = targetFor(repo, wt, undefined);
    const r = await changesFor(t);
    expect(r.mode).toBe('worktree');
    expect(r.truncated).toBe(false);
    expect(summary(r.files)).toEqual(['D b.txt', 'A new.txt', 'M src/a.txt']);
    expect(r.files.find((f) => f.path === 'src/a.txt')?.hunks[0]?.lines).toContainEqual({ kind: '+', text: 'TWO' });

    await revertFile(t, 'src/a.txt');
    expect(readFileSync(join(wt.path, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    await revertFile(t, 'new.txt');
    expect(existsSync(join(wt.path, 'new.txt'))).toBe(false);
    await revertFile(t, 'b.txt');
    expect(readFileSync(join(wt.path, 'b.txt'), 'utf8')).toBe('bee\n');
    expect((await changesFor(t)).files).toEqual([]);
    // The index was never touched.
    expect(git(wt.path, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('includes committed work on the branch (diff against the base)', async () => {
    const wt = await createWorktree(repo, 2, 'Committer');
    writeFileSync(join(wt.path, 'c.txt'), 'c\n');
    git(wt.path, 'add', '.');
    git(wt.path, 'commit', '-q', '-m', 'c');
    expect(summary((await changesFor(targetFor(repo, wt, undefined))).files)).toEqual(['A c.txt']);
  });
});

describe('turn mode', () => {
  it('shows only what changed since the snapshot, not untracked files that were already there', async () => {
    writeFileSync(join(repo, 'src', 'a.txt'), 'one\ntwo\nuser edit\n'); // dirty before the turn
    writeFileSync(join(repo, 'old-untracked.txt'), 'already here\n');
    const snap = await takeSnapshot(repo);
    expect(snap).toBeDefined();
    // The snapshot does not touch the tree nor the stash list.
    expect(readFileSync(join(repo, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\nuser edit\n');
    expect(git(repo, 'stash', 'list')).toBe('');

    writeFileSync(join(repo, 'b.txt'), 'bee\nagent\n');
    writeFileSync(join(repo, 'agent-new.txt'), 'by agent\n');
    const t = targetFor(repo, undefined, snap);
    const r = await changesFor(t);
    expect(r.mode).toBe('turn');
    expect(r.note).toBeUndefined();
    expect(summary(r.files)).toEqual(['A agent-new.txt', 'M b.txt']);

    // Reverting goes back to the snapshot (keeps the user's pre-turn edit elsewhere) and deletes the new file.
    await revertFile(t, 'b.txt');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('bee\n');
    await revertFile(t, 'agent-new.txt');
    expect(existsSync(join(repo, 'agent-new.txt'))).toBe(false);
    expect(readFileSync(join(repo, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\nuser edit\n');
    expect(existsSync(join(repo, 'old-untracked.txt'))).toBe(true);
  });

  it('reverting a file edited before the turn restores the pre-turn content, not HEAD', async () => {
    writeFileSync(join(repo, 'b.txt'), 'bee\nuser\n');
    const t = targetFor(repo, undefined, await takeSnapshot(repo));
    writeFileSync(join(repo, 'b.txt'), 'bee\nuser\nagent\n');
    await revertFile(t, 'b.txt');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('bee\nuser\n');
  });

  it('without a snapshot compares with HEAD and says so', async () => {
    writeFileSync(join(repo, 'b.txt'), 'changed\n');
    const r = await changesFor(targetFor(repo, undefined, undefined));
    expect(r).toMatchObject({ mode: 'turn', note: 'desde o último commit' });
    expect(summary(r.files)).toEqual(['M b.txt']);
  });

  it('a project in a subfolder sees only its own files, with paths relative to it', async () => {
    writeFileSync(join(repo, 'src', 'a.txt'), 'x\n');
    writeFileSync(join(repo, 'b.txt'), 'outside\n');
    writeFileSync(join(repo, 'src', 'n.txt'), 'n\n');
    const t = targetFor(join(repo, 'src'), undefined, undefined);
    expect(summary((await changesFor(t)).files)).toEqual(['M a.txt', 'A n.txt']);
    await revertFile(t, 'a.txt');
    expect(readFileSync(join(repo, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\n');
  });

  it('is "none" outside a repository', async () => {
    const plain = join(base, 'plain');
    mkdirSync(plain);
    expect(await takeSnapshot(plain)).toBeUndefined();
    expect(await changesFor(targetFor(plain, undefined, undefined))).toEqual({ mode: 'none', files: [], truncated: false });
  });

  it('TurnSnapshots keeps the first snapshot while the turn is open', async () => {
    const s = new TurnSnapshots();
    await s.begin('p1', repo);
    const first = s.get('p1')?.rev;
    writeFileSync(join(repo, 'b.txt'), 'mid-turn\n');
    await s.begin('p1', repo); // message sent mid-turn
    expect(s.get('p1')?.rev).toBe(first);
    s.end('p1');
    await s.begin('p1', repo);
    expect(s.get('p1')?.rev).not.toBe(first);
    s.forget('p1');
    expect(s.get('p1')).toBeUndefined();
  });
});

describe('safety', () => {
  it('refuses paths outside the folder, inside .git, or not in the changes', async () => {
    const t = targetFor(repo, undefined, await takeSnapshot(repo));
    expect(await failure(revertFile(t, '../evil.txt'))).toBe('caminho fora da pasta do agente');
    expect(await failure(revertFile(t, 'src/../../evil.txt'))).toBe('caminho fora da pasta do agente');
    expect(await failure(revertFile(t, 'C:/Windows/win.ini'))).toBe('caminho inválido');
    expect(await failure(revertFile(t, '.git/config'))).toBe('caminho inválido');
    // A file that exists but is not a change (e.g. untracked before the turn) is never deleted.
    writeFileSync(join(repo, 'keep.txt'), 'mine\n');
    const t2 = targetFor(repo, undefined, await takeSnapshot(repo));
    expect(await failure(revertFile(t2, 'keep.txt'))).toBe('o arquivo não está entre as mudanças');
    expect(existsSync(join(repo, 'keep.txt'))).toBe(true);
    expect(safePath(repo, 'src\\a.txt').rel).toBe('src/a.txt');
  });

  it('caps large untracked files and large diffs', async () => {
    writeFileSync(join(repo, 'huge.txt'), `${'y'.repeat(99)}\n`.repeat(Math.ceil((DIFF_FILE_CAP * 2) / 100)));
    const r = await changesFor(targetFor(repo, undefined, undefined));
    const f = r.files.find((x) => x.path === 'huge.txt');
    expect(f?.truncated).toBe(true);
    expect(r.truncated).toBe(true);
    // 5 MB tracked diff: git output is cut at DIFF_TOTAL_CAP and flagged.
    writeFileSync(join(repo, 'b.txt'), `${'z'.repeat(99)}\n`.repeat(52_000));
    const big = await changesFor(targetFor(repo, undefined, undefined));
    expect(big.truncated).toBe(true);
    expect(big.files.find((x) => x.path === 'b.txt')?.truncated).toBe(true);
  });

  it('a diff past the total cap still lists every file with exact counts, and they can be reverted', async () => {
    // "b.txt" sorts before "src/a.txt": its 5 MB patch alone passes the cap, so src/a.txt's patch is never read.
    writeFileSync(join(repo, 'b.txt'), `${'z'.repeat(99)}\n`.repeat(52_000));
    writeFileSync(join(repo, 'src', 'a.txt'), 'one\nchanged\n');
    writeFileSync(join(repo, 'zz-new.txt'), 'new\n');
    const t = targetFor(repo, undefined, undefined);
    const r = await changesFor(t);
    expect(r.truncated).toBe(true);
    expect(summary(r.files)).toEqual(['M b.txt', 'M src/a.txt', 'A zz-new.txt']);
    expect(r.files.find((f) => f.path === 'b.txt')).toMatchObject({ added: 52_000, removed: 1 });
    expect(r.files.find((f) => f.path === 'src/a.txt')).toMatchObject({ added: 1, removed: 1, truncated: true, hunks: [] });
    // Untracked past the byte budget: listed without content.
    expect(r.files.find((f) => f.path === 'zz-new.txt')).toMatchObject({ status: 'A', truncated: true });
    await revertFile(t, 'src/a.txt');
    await revertFile(t, 'zz-new.txt');
    expect(readFileSync(join(repo, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(existsSync(join(repo, 'zz-new.txt'))).toBe(false);
  });

  it('marks binary untracked files', async () => {
    writeFileSync(join(repo, 'bin.dat'), Buffer.from([1, 0, 2, 3]));
    const r = await changesFor(targetFor(repo, undefined, undefined));
    expect(r.files.find((x) => x.path === 'bin.dat')).toMatchObject({ status: 'A', binary: true });
  });
});

describe('protected-path flag (0.8 phase 5)', () => {
  it('flags an edit to a protected path found in the turn diff, and reverting clears it', async () => {
    const { protectedChanges } = await import('../src/daemon/rules/flagTurn.js');
    const groups = [{ name: 'testes', paths: ['**/*.test.*', '**/tests/**'] }];
    mkdirSync(join(repo, 'tests'), { recursive: true });
    const t = targetFor(repo, undefined, await takeSnapshot(repo));
    writeFileSync(join(repo, 'tests', 'x.test.ts'), 'it()\n');
    writeFileSync(join(repo, 'src', 'a.txt'), 'one\nthree\n');
    const flagged = protectedChanges((await changesFor(t)).files, groups);
    expect(flagged).toEqual([{ rule: 'testes', paths: ['tests/x.test.ts'] }]);
    await revertFile(t, 'tests/x.test.ts');
    expect(protectedChanges((await changesFor(t)).files, groups)).toEqual([]);
  });

  it('a folder without git yields no changes and no error', async () => {
    const plain = join(base, 'plain');
    mkdirSync(plain);
    expect((await changesFor(targetFor(plain, undefined, undefined))).mode).toBe('none');
  });
});
