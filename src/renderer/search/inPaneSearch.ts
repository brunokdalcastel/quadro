import { fold, foldIndexed, originalRange } from '../../shared/textFold.js';
import type { Item } from '../panes/agent/transcriptModel.js';

export interface FindMatch {
  /** Index in the `items` array. */
  itemIndex: number;
  /** [start, end) in `itemText(item)`. */
  start: number;
  end: number;
}

/** Most matches counted (the bar shows "1000+" past it). */
export const FIND_MAX = 1000;

/** Text of an item as the pane shows it; '' for items that are not searchable (tools, turn ends). */
export function itemText(it: Item): string {
  switch (it.kind) {
    case 'user':
    case 'assistant':
    case 'error':
    case 'leadStatus':
      return it.text;
    case 'approval':
      return it.title;
    case 'tool':
    case 'turnEnd':
    case 'guard':
    case 'guardFlag':
    case 'receipt':
      return '';
  }
}

/** Every occurrence of `query` in the loaded items, in order, ignoring case and accents (Ctrl+F of a pane). */
export function findInItems(items: readonly Item[], query: string): FindMatch[] {
  const q = fold(query);
  if (q.trim() === '') return [];
  const out: FindMatch[] = [];
  items.forEach((it, itemIndex) => {
    if (out.length >= FIND_MAX) return;
    const text = itemText(it);
    if (text === '') return;
    const { flat, owner } = foldIndexed(text);
    for (let at = flat.indexOf(q); at !== -1 && out.length < FIND_MAX; at = flat.indexOf(q, at + q.length)) {
      const [start, end] = originalRange(owner, at, at + q.length);
      out.push({ itemIndex, start, end });
    }
  });
  return out;
}
