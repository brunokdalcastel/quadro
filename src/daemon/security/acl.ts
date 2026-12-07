import { execFile } from 'node:child_process';
import { chmod } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Removes inherited ACEs and grants full control to the current user only. */
export async function restrictToCurrentUser(path: string): Promise<void> {
  if (process.platform !== 'win32') {
    await chmod(path, 0o600);
    return;
  }
  const user = process.env['USERNAME'];
  if (!user) throw new Error('USERNAME is not set; cannot restrict ACL');
  await run('icacls', [path, '/inheritance:r', '/grant:r', `${user}:F`], { windowsHide: true });
}

/** Returns the ACE lines icacls reports for `path` (Windows only). */
export async function listAces(path: string): Promise<string[]> {
  const { stdout } = await run('icacls', [path], { windowsHide: true });
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /:\(/.test(l))
    .map((l) => (l.startsWith(path) ? l.slice(path.length).trim() : l));
}
