import type { SlashCommand } from '../../../shared/types.js';

/** Most entries the menu shows at once. */
export const SLASH_MENU_LIMIT = 50;

/**
 * The command being typed: the draft starts with `/` and the caret is still inside that first word.
 * Returns the text after the slash (may be empty), or null when the menu should stay closed.
 */
export function slashQuery(text: string, caret: number): string | null {
  if (!text.startsWith('/')) return null;
  const end = text.search(/\s/);
  const wordEnd = end === -1 ? text.length : end;
  if (caret < 1 || caret > wordEnd) return null;
  return text.slice(1, wordEnd);
}

function score(c: SlashCommand, q: string): number {
  const name = c.name.toLowerCase();
  // Plugin commands are `plugin:name`: the part after the colon counts as a start too.
  const short = name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;
  if (name === q || short === q) return 0;
  if (short.startsWith(q)) return 1;
  if (name.startsWith(q)) return 2;
  if (name.includes(q)) return 3;
  if ((c.description ?? '').toLowerCase().includes(q)) return 4;
  return -1;
}

/** Commands matching `query`, best first; ties keep shorter names, then alphabetical order. */
export function filterCommands(commands: readonly SlashCommand[], query: string, limit = SLASH_MENU_LIMIT): SlashCommand[] {
  const q = query.trim().toLowerCase();
  const ranked: { c: SlashCommand; s: number }[] = [];
  for (const c of commands) {
    const s = q === '' ? 0 : score(c, q);
    if (s >= 0) ranked.push({ c, s });
  }
  ranked.sort((a, b) => a.s - b.s || (q === '' ? 0 : a.c.name.length - b.c.name.length) || a.c.name.localeCompare(b.c.name));
  return ranked.slice(0, limit).map((r) => r.c);
}

/** Replaces the first word of the draft with `/name ` and keeps what came after it. */
export function applyCommand(text: string, name: string): { text: string; caret: number } {
  const end = text.search(/\s/);
  const rest = end === -1 ? '' : text.slice(end).replace(/^[ \t]+/, '');
  const head = `/${name} `;
  return { text: head + rest, caret: head.length };
}
