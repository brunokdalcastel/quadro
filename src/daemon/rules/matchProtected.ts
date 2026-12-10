import { isAbsolute, posix, relative, resolve } from 'node:path';
import type { ProtectedGroup } from '../../shared/rules.js';

const norm = (s: string): string => s.replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').toLowerCase();

/**
 * The first protected group a project-relative path falls in. Path and globs are normalized to `/` and lower case
 * (Node's glob matching is case-sensitive even on Windows, where file names are not).
 */
export function matchesProtected(relPath: string, groups: readonly Pick<ProtectedGroup, 'name' | 'paths'>[]): { name: string } | undefined {
  const p = norm(relPath);
  if (p === '' || p.split('/').includes('..')) return undefined;
  for (const g of groups) {
    for (const glob of g.paths) {
      try {
        if (posix.matchesGlob(p, norm(glob))) return { name: g.name };
      } catch {
        /* a malformed glob matches nothing */
      }
    }
  }
  return undefined;
}

/** Path of the pane's cwd-relative form, or undefined when it is outside the cwd. */
export function relativeToCwd(cwd: string, p: string): string | undefined {
  const rel = relative(resolve(cwd), isAbsolute(p) ? resolve(p) : resolve(cwd, p));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return rel.replaceAll('\\', '/');
}
