// Remembers an in-app install between the old app quitting and the new one starting (no electron imports).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { compareVersions } from './releases.js';

/** The installer stops the app, replaces the files and relaunches it in well under this. */
export const INSTALL_GRACE_MS = 3 * 60_000;

export interface InstallAttempt {
  version: string;
  at: number;
  /** Installer log (`/LOG=`). */
  log: string;
}

export type AttemptState =
  | { kind: 'none' }
  /** The installer is (probably) still running: opening the app now would hold files it must replace. */
  | { kind: 'in-progress'; attempt: InstallAttempt }
  | { kind: 'done' }
  /** The grace period passed and the old version is still here. */
  | { kind: 'failed'; attempt: InstallAttempt };

export function classifyAttempt(a: InstallAttempt | undefined, current: string, now: number): AttemptState {
  if (!a) return { kind: 'none' };
  try {
    if (compareVersions(current, a.version) >= 0) return { kind: 'done' };
  } catch {
    return { kind: 'done' }; // unreadable marker: forget it
  }
  return now - a.at < INSTALL_GRACE_MS ? { kind: 'in-progress', attempt: a } : { kind: 'failed', attempt: a };
}

export function readAttempt(file: string): InstallAttempt | undefined {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<InstallAttempt>;
    if (typeof v.version !== 'string' || typeof v.at !== 'number' || typeof v.log !== 'string') return undefined;
    return { version: v.version, at: v.at, log: v.log };
  } catch {
    return undefined;
  }
}

export function writeAttempt(file: string, a: InstallAttempt): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(a));
}

export function clearAttempt(file: string): void {
  rmSync(file, { force: true });
}
