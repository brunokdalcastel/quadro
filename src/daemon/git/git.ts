import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

export interface GitResult {
  stdout: string;
  stderr: string;
  /** Exit code; -1 when git could not be started or was killed (timeout, byte cap). */
  code: number;
  truncated: boolean;
}

export interface RunGitOptions {
  cwd: string;
  timeoutMs?: number;
  maxBytes?: number;
}

export const GIT_TIMEOUT_MS = 15_000;
export const GIT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * The only place the daemon runs git. No shell, hidden window, timeout and byte cap. Success is decided by the exit
 * code alone: git writes CRLF warnings to stderr even when it succeeds.
 */
export function runGit(args: string[], opts: RunGitOptions): Promise<GitResult> {
  const maxBytes = opts.maxBytes ?? GIT_MAX_BYTES;
  return new Promise((done) => {
    let out = '';
    let err = '';
    let bytes = 0;
    let truncated = false;
    let finished = false;
    const finish = (code: number): void => {
      if (finished) return;
      finished = true;
      done({ stdout: out, stderr: err, code: truncated ? -1 : code, truncated });
    };
    let child: ReturnType<typeof execFile>;
    try {
      child = execFile('git', args, {
        cwd: opts.cwd,
        windowsHide: true,
        timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: Number.MAX_SAFE_INTEGER, // capped below, by hand
        encoding: 'utf8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      });
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
      finish(-1);
      return;
    }
    const take = (chunk: string, to: 'out' | 'err'): void => {
      if (truncated) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        truncated = true;
        child.kill();
        return;
      }
      if (to === 'out') out += chunk;
      else err += chunk;
    };
    child.stdout?.on('data', (c: string) => take(c, 'out'));
    child.stderr?.on('data', (c: string) => take(c, 'err'));
    child.on('error', (e) => {
      err ||= e.message;
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });
}

let available: Promise<boolean> | undefined;

/** Whether `git` runs at all (cached for the daemon's lifetime). */
export function gitAvailable(): Promise<boolean> {
  available ??= runGit(['--version'], { cwd: process.cwd(), timeoutMs: 5_000 }).then((r) => r.code === 0);
  return available;
}

/** For tests only. */
export function resetGitAvailableCache(): void {
  available = undefined;
}

/** Top folder of the repository that contains `dir`, or undefined when `dir` is not in a repository. */
export async function repoRoot(dir: string): Promise<string | undefined> {
  const r = await runGit(['rev-parse', '--show-toplevel'], { cwd: dir });
  if (r.code !== 0) return undefined;
  const line = r.stdout.trim();
  return line === '' ? undefined : resolve(line);
}

export async function headSha(dir: string): Promise<string | undefined> {
  const r = await runGit(['rev-parse', 'HEAD'], { cwd: dir });
  const sha = r.stdout.trim();
  return r.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}

/** True when the working tree has changes (tracked or untracked). Throws if git fails. */
export async function isDirty(dir: string): Promise<boolean> {
  const r = await runGit(['status', '--porcelain'], { cwd: dir });
  if (r.code !== 0) throw new Error(`git status failed: ${r.stderr.trim() || `exit ${r.code}`}`);
  return r.stdout.trim() !== '';
}
