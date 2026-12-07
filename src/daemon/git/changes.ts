import { open, stat, unlink } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { DIFF_FILE_CAP, DIFF_MAX_FILES, DIFF_TOTAL_CAP, newFileDiff, parseUnifiedDiff, type DiffFile } from '../../shared/diff.js';
import type { Worktree } from '../../shared/types.js';
import { gitAvailable, headSha, repoRoot, runGit } from './git.js';

/** What changed for an agent (B2): its worktree since the base, or the shared folder since the turn started. */
export interface ChangesResult {
  mode: 'worktree' | 'turn' | 'none';
  files: DiffFile[];
  truncated: boolean;
  note?: string;
}

/** Start of a turn of a non-isolated agent: stash commit (or HEAD) + untracked files at that moment. */
export interface TurnSnapshot {
  dir: string;
  rev: string;
  untracked: Set<string>;
}

/** Where an agent's changes live. */
export type ChangesTarget = { kind: 'worktree'; dir: string; base: string } | { kind: 'turn'; dir: string; snapshot: TurnSnapshot | undefined };

export class ChangesError extends Error {}

/** Every git call here takes paths literally (no glob magic in file names). */
const GIT = ['-c', 'core.quotepath=false', '--literal-pathspecs'];

export function targetFor(projectPath: string, worktree: Worktree | undefined, snapshot: TurnSnapshot | undefined): ChangesTarget {
  return worktree ? { kind: 'worktree', dir: worktree.path, base: worktree.base } : { kind: 'turn', dir: projectPath, snapshot };
}

/** Untracked, not ignored files under `dir`, relative to it with `/`. */
export async function untrackedFiles(dir: string): Promise<string[]> {
  const r = await runGit([...GIT, 'ls-files', '-z', '--others', '--exclude-standard'], { cwd: dir });
  if (r.code !== 0) throw new ChangesError(`git ls-files falhou: ${r.stderr.trim() || `código ${r.code}`}`);
  return r.stdout.split('\0').filter((p) => p !== '');
}

/** Takes the turn snapshot. Undefined when `dir` is not in a repository with commits (or git is missing). */
export async function takeSnapshot(dir: string): Promise<TurnSnapshot | undefined> {
  if (!(await gitAvailable()) || !(await repoRoot(dir))) return undefined;
  const s = await runGit(['stash', 'create'], { cwd: dir });
  let rev = s.code === 0 ? s.stdout.trim() : '';
  if (!/^[0-9a-f]{40,64}$/.test(rev)) rev = (await headSha(dir)) ?? '';
  if (rev === '') return undefined;
  return { dir, rev, untracked: new Set(await untrackedFiles(dir)) };
}

/** Reads at most DIFF_FILE_CAP bytes. */
async function readHead(path: string): Promise<{ buf: Buffer; size: number }> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const buf = Buffer.alloc(Math.min(size, DIFF_FILE_CAP));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return { buf: buf.subarray(0, bytesRead), size };
  } finally {
    await fh.close();
  }
}

/** Diff entries for untracked files (git diff does not show them). */
async function untrackedDiffs(dir: string, paths: string[], budget: { files: number; bytes: number }): Promise<{ files: DiffFile[]; truncated: boolean }> {
  const files: DiffFile[] = [];
  let truncated = false;
  for (const p of paths.sort()) {
    if (budget.files <= 0) {
      truncated = true;
      break;
    }
    if (budget.bytes <= 0) {
      // Out of byte budget: still listed (it can be reverted), content not shown.
      budget.files--;
      files.push({ path: p, status: 'A', binary: false, hunks: [], truncated: true, added: 0, removed: 0 });
      truncated = true;
      continue;
    }
    let head: { buf: Buffer; size: number };
    try {
      if (!(await stat(resolve(dir, p))).isFile()) continue;
      head = await readHead(resolve(dir, p));
    } catch {
      continue; // gone or unreadable since ls-files
    }
    budget.files--;
    budget.bytes -= head.buf.length;
    const cut = head.size > head.buf.length;
    if (head.buf.subarray(0, 8000).includes(0)) {
      files.push({ path: p, status: 'A', binary: true, hunks: [], truncated: false, added: 0, removed: 0 });
      continue;
    }
    let text = head.buf.toString('utf8');
    // Do not show half a line at the cut.
    if (cut) text = text.slice(0, text.lastIndexOf('\n') + 1);
    const [f] = parseUnifiedDiff(newFileDiff(p, text));
    if (!f) continue;
    if (cut) {
      f.truncated = true;
      truncated = true;
    }
    files.push(f);
  }
  return { files, truncated };
}

/** The revision changes are compared with, or undefined when there is none (no repository / no commits). */
async function baseOf(t: ChangesTarget): Promise<{ rev: string; note?: string } | undefined> {
  if (!(await gitAvailable()) || !(await repoRoot(t.dir))) return undefined;
  if (t.kind === 'worktree') return { rev: t.base };
  if (t.snapshot) return { rev: t.snapshot.rev };
  const head = await headSha(t.dir);
  return head ? { rev: head, note: 'desde o último commit' } : undefined;
}

/** `git diff --name-status -z` → path → status (T, a type change, counts as M). */
export function parseNameStatus(out: string): Map<string, DiffFile['status']> {
  const m = new Map<string, DiffFile['status']>();
  const t = out.split('\0');
  for (let i = 0; i + 1 < t.length; i += 2) {
    const st = (t[i] ?? '').charAt(0);
    const path = t[i + 1] ?? '';
    if (path !== '') m.set(path, st === 'A' ? 'A' : st === 'D' ? 'D' : 'M');
  }
  return m;
}

/** `git diff --numstat -z` → path → line counts (binary files report `-`). */
export function parseNumstat(out: string): Map<string, { added: number; removed: number; binary: boolean }> {
  const m = new Map<string, { added: number; removed: number; binary: boolean }>();
  for (const rec of out.split('\0')) {
    const x = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(rec);
    if (!x) continue;
    const binary = x[1] === '-';
    m.set(x[3] as string, { added: binary ? 0 : Number(x[1]), removed: binary ? 0 : Number(x[2]), binary });
  }
  return m;
}

export async function changesFor(t: ChangesTarget): Promise<ChangesResult> {
  const base = await baseOf(t);
  if (!base) return { mode: 'none', files: [], truncated: false };
  const diffArgs = [...GIT, 'diff', '--no-color', '--no-ext-diff', '--no-renames', '--relative'];
  const fail = (what: string, r: { stderr: string; code: number }): never => {
    throw new ChangesError(`git diff ${what}falhou: ${r.stderr.trim() || `código ${r.code}`}`);
  };
  // The file list and line counts come from small outputs that are never cut; only the patch text is capped,
  // so a huge file cannot hide the files after it.
  const ns = await runGit([...diffArgs, '--name-status', '-z', base.rev, '--'], { cwd: t.dir });
  if (ns.code !== 0) fail('--name-status ', ns);
  const num = await runGit([...diffArgs, '--numstat', '-z', base.rev, '--'], { cwd: t.dir });
  if (num.code !== 0) fail('--numstat ', num);
  const r = await runGit([...diffArgs, base.rev, '--'], { cwd: t.dir, maxBytes: DIFF_TOTAL_CAP });
  if (r.code !== 0 && !r.truncated) fail('', r);
  const parsed = new Map(parseUnifiedDiff(r.stdout).map((f) => [f.path, f]));
  const counts = parseNumstat(num.stdout);
  const files: DiffFile[] = [];
  let truncated = r.truncated;
  for (const [path, status] of parseNameStatus(ns.stdout)) {
    if (files.length >= DIFF_MAX_FILES) {
      truncated = true;
      break;
    }
    const c = counts.get(path);
    const f = parsed.get(path) ?? { path, status, binary: false, hunks: [], truncated: true, added: 0, removed: 0 };
    f.status = status;
    if (c) {
      f.added = c.added;
      f.removed = c.removed;
      f.binary = c.binary;
      if (c.binary) f.truncated = false;
    }
    // A file cut in the middle by the total cap has partial hunks.
    if (r.truncated && f === parsed.get(path) && f.added + f.removed > f.hunks.reduce((n, h) => n + h.lines.filter((l) => l.kind !== ' ').length, 0)) f.truncated = true;
    truncated ||= f.truncated;
    files.push(f);
  }

  const all = await untrackedFiles(t.dir);
  const snap = t.kind === 'turn' ? t.snapshot : undefined;
  const fresh = snap ? all.filter((p) => !snap.untracked.has(p)) : all;
  const known = new Set(files.map((f) => f.path));
  const extra = await untrackedDiffs(
    t.dir,
    fresh.filter((p) => !known.has(p)),
    { files: DIFF_MAX_FILES - files.length, bytes: r.truncated ? 0 : DIFF_TOTAL_CAP - Buffer.byteLength(r.stdout) },
  );
  files.push(...extra.files);
  truncated ||= extra.truncated;
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { mode: t.kind, files, truncated, ...(base.note && { note: base.note }) };
}

/** Resolves `path` (relative to `dir`, `/` or `\`) and refuses anything outside it or inside `.git`. */
export function safePath(dir: string, path: string): { abs: string; rel: string } {
  if (path === '' || isAbsolute(path) || /^[a-zA-Z]:/.test(path)) throw new ChangesError('caminho inválido');
  const abs = resolve(dir, path);
  const rel = relative(dir, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new ChangesError('caminho fora da pasta do agente');
  if (rel.split(sep).some((s) => s.toLowerCase() === '.git')) throw new ChangesError('caminho inválido');
  return { abs, rel: rel.split(sep).join('/') };
}

/**
 * Undoes one file of the changes: back to the base when it existed there, deleted when it is new. Only a file that is
 * currently listed in the changes can be reverted; the index and other files are never touched.
 */
export async function revertFile(t: ChangesTarget, path: string): Promise<void> {
  const { abs, rel } = safePath(t.dir, path);
  const base = await baseOf(t);
  if (!base) throw new ChangesError('sem repositório git');
  const current = await changesFor(t);
  if (!current.files.some((f) => f.path === rel)) throw new ChangesError('o arquivo não está entre as mudanças');
  const inBase = await runGit([...GIT, 'ls-tree', '--name-only', base.rev, '--', rel], { cwd: t.dir });
  if (inBase.code !== 0) throw new ChangesError(`git ls-tree falhou: ${inBase.stderr.trim() || `código ${inBase.code}`}`);
  if (inBase.stdout.trim() === '') {
    await unlink(abs);
    return;
  }
  const r = await runGit([...GIT, 'restore', `--source=${base.rev}`, '--worktree', '--', rel], { cwd: t.dir });
  if (r.code !== 0) throw new ChangesError(`git restore falhou: ${r.stderr.trim() || `código ${r.code}`}`);
}

/** Turn snapshots of non-isolated agents, in memory (lost on daemon restart → "desde o último commit"). */
export class TurnSnapshots {
  private readonly snaps = new Map<string, TurnSnapshot>();
  /** Panes whose turn is running: a message sent mid-turn does not move the snapshot. */
  private readonly open = new Set<string>();

  /** Called before a message reaches the agent. Waits at most `waitMs` so a slow repository never delays the agent much. */
  async begin(paneId: string, dir: string, waitMs = 3_000): Promise<void> {
    if (this.open.has(paneId)) return;
    this.open.add(paneId);
    const job = takeSnapshot(dir).then(
      (s) => {
        if (s) this.snaps.set(paneId, s);
        else this.snaps.delete(paneId);
      },
      () => this.snaps.delete(paneId),
    );
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([job, new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
    clearTimeout(timer);
  }

  end(paneId: string): void {
    this.open.delete(paneId);
  }

  get(paneId: string): TurnSnapshot | undefined {
    return this.snaps.get(paneId);
  }

  forget(paneId: string): void {
    this.open.delete(paneId);
    this.snaps.delete(paneId);
  }
}
