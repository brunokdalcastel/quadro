import type { Pane } from '../../shared/types.js';

/** Panes drawn on the canvas, minimap, links, explorer and search: everything but hidden ones (the coordinator). */
export function visiblePanes(list: readonly Pane[]): Pane[] {
  return list.filter((p) => !p.hidden);
}
