import { randomBytes, randomUUID } from 'node:crypto';

export type IdPrefix = 'prj' | 'pane' | 'grp' | 'ses' | 'con';

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${randomUUID()}`;
}

/** 32 random bytes, base64url. Used for the daemon token and per-pane capability tokens. */
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}
