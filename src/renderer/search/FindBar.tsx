import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Icon } from '../components/Icon.js';
import type { Item } from '../panes/agent/transcriptModel.js';
import { useStore } from '../state/store.js';
import { clearPaneHighlights, rangesIn, scrollToTarget, setPaneHighlights } from './domHighlight.js';
import { FIND_MAX, findInItems } from './inPaneSearch.js';

/** Ctrl+F (without Shift) on a focused pane, outside a terminal. */
export const isFindShortcut = (e: KeyboardEvent): boolean =>
  e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'f';

/** The element the user last pressed the mouse on (decides whether Ctrl+F belongs to a pane or to the coordinator bar). */
let lastPointerTarget: EventTarget | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => (lastPointerTarget = e.target), true);
}
const insideCoordinatorBar = (t: EventTarget | null): boolean => t instanceof Element && t.closest('.coord') !== null;

/**
 * Find inside an agent pane's loaded items: Ctrl+F opens it when the pane has focus, the matches are painted
 * with highlights and the current one is scrolled into the middle of the list.
 * With `within` (the coordinator bar), Ctrl+F opens when the last click or the key's target is inside that element.
 */
export function usePaneFind(paneId: string, items: readonly Item[], scroller: RefObject<HTMLDivElement | null>, within?: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => (open ? findInItems(items, query) : []), [open, items, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!isFindShortcut(e)) return;
      const s = useStore.getState();
      if (s.paletteOpen || s.searchOpen) return;
      if (within) {
        const root = within.current;
        const mine = (t: EventTarget | null): boolean => root !== null && t instanceof Node && root.contains(t);
        if (!mine(e.target) && !mine(lastPointerTarget)) return;
      } else if (s.ui.focusId !== paneId || insideCoordinatorBar(e.target) || insideCoordinatorBar(lastPointerTarget)) return;
      if (e.target instanceof Element && e.target.closest('.xterm')) return;
      e.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => input.current?.select());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paneId, within]);

  useEffect(() => setIndex(0), [query]);
  const current = matches.length === 0 ? -1 : Math.min(index, matches.length - 1);

  // Paint every match; ranges come from the rendered rows (the k-th occurrence in an item is its k-th range).
  useEffect(() => {
    const root = scroller.current;
    if (!open || !root || matches.length === 0) {
      clearPaneHighlights(paneId);
      return;
    }
    const all: Range[] = [];
    let cur: Range | undefined;
    const ordinal = new Map<number, number>();
    const rowRanges = new Map<number, Range[]>();
    matches.forEach((m, i) => {
      const k = ordinal.get(m.itemIndex) ?? 0;
      ordinal.set(m.itemIndex, k + 1);
      let ranges = rowRanges.get(m.itemIndex);
      if (!ranges) {
        const key = items[m.itemIndex]?.key;
        const row = key === undefined ? null : root.querySelector(`[data-item-key="${key}"]`);
        ranges = row ? rangesIn(row, query) : [];
        rowRanges.set(m.itemIndex, ranges);
        all.push(...ranges);
      }
      if (i === current) cur = ranges[k];
    });
    setPaneHighlights(paneId, all, cur);
  }, [open, matches, current, items, query, paneId, scroller]);

  // Scroll only when the current match changes (not on every streamed delta).
  useEffect(() => {
    const root = scroller.current;
    const m = current >= 0 ? matches[current] : undefined;
    if (!open || !root || !m) return;
    const key = items[m.itemIndex]?.key;
    const row = key === undefined ? null : root.querySelector(`[data-item-key="${key}"]`);
    if (!row) return;
    const k = matches.slice(0, current).filter((x) => x.itemIndex === m.itemIndex).length;
    scrollToTarget(root, rangesIn(row, query)[k] ?? row);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current, query]);

  useEffect(() => () => clearPaneHighlights(paneId), [paneId]);

  const step = (d: 1 | -1): void => {
    if (matches.length === 0) return;
    setIndex((current + d + matches.length) % matches.length);
  };
  const close = (): void => {
    setOpen(false);
    clearPaneHighlights(paneId);
  };
  return { open, query, setQuery, matches, current, step, close, input };
}

type Find = ReturnType<typeof usePaneFind>;

/** The bar at the top of the pane: "n de m", ↑/↓, Enter/Shift+Enter and Esc. */
export function FindBar({ find }: { find: Find }) {
  const total = find.matches.length;
  const count = find.query.trim() === '' ? '' : total === 0 ? 'nenhum' : `${find.current + 1} de ${total >= FIND_MAX ? `${FIND_MAX}+` : total}`;
  return (
    <div className="find-bar" data-testid="find-bar" onPointerDown={(e) => e.stopPropagation()}>
      <Icon name="search" size={13} />
      <input
        ref={find.input}
        data-testid="find-input"
        value={find.query}
        placeholder="Buscar nesta conversa"
        spellCheck={false}
        onChange={(e) => find.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            find.step(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            find.close();
          }
        }}
      />
      <span className="find-count" data-testid="find-count">
        {count}
      </span>
      <button className="ag-icon-btn" title="Anterior (Shift+Enter)" disabled={total === 0} onClick={() => find.step(-1)}>
        <Icon name="chevronUp" size={13} />
      </button>
      <button className="ag-icon-btn" title="Próxima (Enter)" disabled={total === 0} onClick={() => find.step(1)}>
        <Icon name="chevronDown" size={13} />
      </button>
      <button className="ag-icon-btn" title="Fechar (Esc)" onClick={find.close}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}
