import { useEffect, type RefObject } from 'react';
import { fold } from '../../shared/textFold.js';
import { useStore } from '../state/store.js';
import { scrollToTarget } from './domHighlight.js';

const nextFrame = (): Promise<void> => new Promise((ok) => requestAnimationFrame(() => ok()));

/** The row of item `seq`, or else the newest row whose text has every term (items received live carry no seq). */
export function findRevealRow(root: HTMLElement, seq: number | undefined, terms: readonly string[] | undefined): HTMLElement | undefined {
  if (seq !== undefined) {
    const el = root.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (el) return el;
  }
  const want = (terms ?? []).map(fold).filter((t) => t !== '');
  if (want.length === 0) return undefined;
  const rows = [...root.querySelectorAll<HTMLElement>('[data-item-key]')].reverse();
  return rows.find((r) => {
    const text = fold(r.textContent ?? '');
    return want.every((t) => text.includes(t));
  });
}

/**
 * Consumes the store's `reveal` request for `paneId`: pages the transcript back to the item, scrolls it into the
 * middle of the list and flashes it. `onStart` runs first (e.g. switch the pane to its conversation tab).
 */
export function useRevealRequest(
  paneId: string,
  t: { ready: boolean; scroller: RefObject<HTMLDivElement | null>; loadUntil(seq: number): Promise<boolean> },
  onStart?: () => void,
): void {
  const reveal = useStore((s) => (s.reveal?.paneId === paneId ? s.reveal : null));
  const { ready, scroller, loadUntil } = t;
  useEffect(() => {
    if (!reveal || !ready) return;
    const { clearReveal, pushNotice } = useStore.getState();
    clearReveal(reveal.nonce);
    onStart?.();
    void (async () => {
      if (reveal.seq !== undefined) await loadUntil(reveal.seq);
      await nextFrame();
      await nextFrame();
      const root = scroller.current;
      if (!root?.isConnected) return; // the pane went away meanwhile
      const row = findRevealRow(root, reveal.seq, reveal.terms);
      if (!row) {
        pushNotice('Essa mensagem não está mais no histórico deste painel.');
        return;
      }
      scrollToTarget(root, row);
      row.classList.add('ag-flash');
      setTimeout(() => row.classList.remove('ag-flash'), 1600);
    })();
    // Not cancelled on cleanup: clearing the request re-runs this effect while the reveal is still running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, ready]);
}
