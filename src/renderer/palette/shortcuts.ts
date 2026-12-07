export type PaletteShortcut = 'palette' | 'search';

/**
 * Which window shortcut `e` is: Ctrl+Shift+K (palette, anywhere), Ctrl+K (palette, but not inside a terminal,
 * where the shell keeps it) or Ctrl+Shift+F (project search). Undefined for anything else.
 */
export function paletteShortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, inTerminal: boolean): PaletteShortcut | undefined {
  if (!e.ctrlKey || e.altKey || e.metaKey) return undefined;
  const k = e.key.toLowerCase();
  if (k === 'k') return e.shiftKey || !inTerminal ? 'palette' : undefined;
  if (k === 'f' && e.shiftKey) return 'search';
  return undefined;
}
