import type { ReceiptCriterion } from './types.js';

/** Summary of the done criteria (0.10, G4), shared by the daemon and the receipt view. Pure. */

/** "Critérios: 2 de 3 provados". Check criteria count as proved once marked. */
export function criteriaLine(items: readonly ReceiptCriterion[]): string {
  const ok = items.filter((i) => i.state === 'provado' || i.state === 'conferido').length;
  return `Critérios: ${ok} de ${items.length} ${items.length === 1 ? 'provado' : 'provados'}`;
}

/** The team is done only when every command criterion is proved (not suspicious) and every check is marked. */
export function criteriaDone(items: readonly ReceiptCriterion[]): boolean {
  return items.length > 0 && items.every((i) => i.state === 'provado' || i.state === 'conferido');
}
