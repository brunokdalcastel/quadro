import { HIDDEN_TOOLS } from '../panes/agent/toolLabels.js';
import type { Item } from '../panes/agent/transcriptModel.js';

/** Work of one turn folded into a single line: "Trabalhou por 39 s · N ações". */
export interface WorkRow {
  kind: 'work';
  key: number;
  /** Tool calls and intermediate assistant messages, in order. */
  items: Item[];
  actions: number;
  failed: number;
  running: boolean;
  durationMs?: number;
}
export type TurnRow = { kind: 'item'; item: Item } | WorkRow;

const startsTurn = (it: Item): boolean => it.kind === 'user' || it.kind === 'leadStatus';

/**
 * Coordinator bar layout. Each turn shows its trigger (user message or lead status), approvals, errors and
 * the final answer; everything else (tool calls and the messages between them) goes into one collapsed
 * work row placed where the work began.
 */
export function turnRows(items: Item[]): TurnRow[] {
  const rows: TurnRow[] = [];
  let body: Item[] = [];

  const flush = (end: Extract<Item, { kind: 'turnEnd' }> | undefined, last = false): void => {
    const visibleTools = body.filter((it) => it.kind === 'tool' && !HIDDEN_TOOLS.has(it.name));
    // The answer is the last assistant message, once no tool call came after it.
    let answer = -1;
    for (let i = body.length - 1; i >= 0; i--) {
      const it = body[i];
      if (it?.kind === 'assistant') {
        answer = i;
        break;
      }
      if (it?.kind === 'tool' && !HIDDEN_TOOLS.has(it.name)) break;
    }
    const work: Item[] = [];
    let slot = -1;
    body.forEach((it, i) => {
      const folded = (it.kind === 'tool' && !HIDDEN_TOOLS.has(it.name)) || (it.kind === 'assistant' && i !== answer);
      if (folded) {
        if (slot < 0) slot = rows.length;
        work.push(it);
      } else if (it.kind !== 'tool') rows.push({ kind: 'item', item: it });
    });
    if (slot >= 0 && work[0]) {
      const failed = visibleTools.filter((t) => t.kind === 'tool' && t.done && !t.ok).length;
      rows.splice(slot, 0, {
        kind: 'work',
        key: work[0].key,
        items: work,
        actions: visibleTools.length,
        failed,
        running: end === undefined && last,
        ...(end?.durationMs !== undefined && { durationMs: end.durationMs }),
      });
    }
    if (end) rows.push({ kind: 'item', item: end });
    body = [];
  };

  for (const it of items) {
    if (startsTurn(it)) {
      // A trigger arriving mid-turn (e.g. history paged in the middle) still closes what came before.
      if (body.length > 0) flush(undefined);
      rows.push({ kind: 'item', item: it });
    } else if (it.kind === 'turnEnd') flush(it);
    else body.push(it);
  }
  if (body.length > 0) flush(undefined, true);
  return rows;
}
