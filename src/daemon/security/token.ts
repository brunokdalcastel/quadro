import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { newSecret } from '../../shared/ids.js';
import { tokenPath } from '../config/paths.js';
import { restrictToCurrentUser } from './acl.js';

export async function readToken(): Promise<string | undefined> {
  try {
    const t = (await readFile(tokenPath(), 'utf8')).trim();
    return t.length > 0 ? t : undefined;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export async function loadOrCreateToken(): Promise<string> {
  const existing = await readToken();
  if (existing) return existing;
  const token = newSecret();
  await writeFile(tokenPath(), token, { encoding: 'utf8', mode: 0o600 });
  await restrictToCurrentUser(tokenPath());
  return token;
}

/** Constant-time comparison that tolerates different lengths. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}
