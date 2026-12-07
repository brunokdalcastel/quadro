import { readFile, rm, writeFile } from 'node:fs/promises';
import { daemonInfoPath } from '../config/paths.js';
import { restrictToCurrentUser } from '../security/acl.js';
import { readToken } from '../security/token.js';

export const EXIT_ALREADY_RUNNING = 3;

/** Contents of daemon.json. Never contains the token. */
export interface DaemonInfo {
  pid: number;
  port: number;
  version: string;
  startedAt: number;
  /** Diagnostics only: which node.exe runs the daemon (embedded in packaged builds). */
  execPath?: string;
}

export async function readDaemonInfo(): Promise<DaemonInfo | undefined> {
  try {
    const j = JSON.parse(await readFile(daemonInfoPath(), 'utf8')) as Partial<DaemonInfo>;
    if (Number.isInteger(j.pid) && Number.isInteger(j.port)) return j as DaemonInfo;
    return undefined;
  } catch {
    return undefined;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when daemon.json points to a live daemon that answers /health with our token. */
export async function isDaemonRunning(info: DaemonInfo | undefined): Promise<boolean> {
  if (!info || info.pid === process.pid || !pidAlive(info.pid)) return false;
  const token = await readToken();
  if (!token) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { pid?: number };
    return body.pid === info.pid;
  } catch {
    return false;
  }
}

export async function writeDaemonInfo(info: DaemonInfo): Promise<void> {
  const p = daemonInfoPath();
  await writeFile(p, JSON.stringify(info), { encoding: 'utf8', mode: 0o600 });
  await restrictToCurrentUser(p);
}

/** Removes daemon.json only if it still belongs to this process. */
export async function removeDaemonInfo(): Promise<void> {
  const info = await readDaemonInfo();
  if (info && info.pid === process.pid) await rm(daemonInfoPath(), { force: true });
}
