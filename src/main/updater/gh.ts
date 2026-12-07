import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export type GhErrorCode = 'gh-missing' | 'gh-auth' | 'network' | 'not-found';

export class GhError extends Error {
  constructor(
    readonly code: GhErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GhError';
  }
}

/** Runs `gh` with `args` and resolves its stdout; rejects with a GhError. */
export type GhRunner = (args: string[], opts?: { timeoutMs?: number }) => Promise<string>;

export const GH_TIMEOUT_MS = 30_000;

/** Classifies a failed `gh` run from its stderr. Unknown failures count as network problems. */
export function classifyGhError(stderr: string): GhErrorCode {
  const s = stderr.toLowerCase();
  if (s.includes('gh auth login') || s.includes('not logged') || s.includes('http 401') || s.includes('bad credentials') || s.includes('authentication'))
    return 'gh-auth';
  if (s.includes('release not found') || s.includes('http 404') || s.includes('could not resolve to a repository') || s.includes('no assets'))
    return 'not-found';
  return 'network';
}

/** Finds `gh.exe` on PATH (no shell involved). */
export function findGh(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | undefined {
  const path = env['PATH'] ?? env['Path'] ?? '';
  for (const dir of path.split(delimiter)) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (!d) continue;
    const candidate = join(d, process.platform === 'win32' ? 'gh.exe' : 'gh');
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

export const runGh: GhRunner = (args, opts) =>
  new Promise((resolve, reject) => {
    const exe = findGh();
    if (!exe) return reject(new GhError('gh-missing', 'GitHub CLI (gh) não encontrado no PATH'));
    execFile(
      exe,
      args,
      { timeout: opts?.timeoutMs ?? GH_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new GhError('gh-missing', 'GitHub CLI (gh) não encontrado'));
        if (err.killed) return reject(new GhError('network', 'gh não respondeu a tempo'));
        const text = String(stderr || err.message).trim();
        reject(new GhError(classifyGhError(text), text.split(/\r?\n/)[0] ?? text));
      },
    );
  });
