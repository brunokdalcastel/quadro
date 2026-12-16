import type { ImportCandidate, ImportOrigin } from '../../../shared/connectors.js';

export const ORIGIN_LABEL: Record<ImportOrigin, string> = {
  'claude-user': 'Claude (usuário)',
  'claude-project': 'Claude (projeto)',
  codex: 'Codex',
};

/** Whether a candidate can be checked at all. */
export const importable = (c: ImportCandidate): boolean => c.status === 'ok' && c.alreadyAdded === undefined;

/** Checked when the list opens: importable and not turned off in Codex. */
export function defaultSelection(items: readonly ImportCandidate[]): Set<string> {
  return new Set(items.filter((c) => importable(c) && c.disabledThere !== true).map((c) => c.key));
}

/**
 * Keys to send: the checked importable ones, at most one per command line (the daemon would refuse the
 * second as "already exists"; the first in list order wins).
 */
export function keysToImport(items: readonly ImportCandidate[], selected: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of items) {
    if (!selected.has(c.key) || !importable(c) || !c.preview) continue;
    const run = JSON.stringify([c.preview.command.trim().toLowerCase(), c.preview.args]);
    if (seen.has(run)) continue;
    seen.add(run);
    out.push(c.key);
  }
  return out;
}
