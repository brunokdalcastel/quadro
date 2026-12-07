import type { Item } from './transcriptModel.js';

type Tool = Extract<Item, { kind: 'tool' }>;

/** Internal plumbing of the CLIs: never worth a row in the chat. */
export const HIDDEN_TOOLS = new Set(['ToolSearch']);

export { quadroTool, toolLabel, type PaneName } from '../../../shared/toolLabels.js';

export type Row = { kind: 'item'; item: Item } | { kind: 'tools'; key: number; tools: Tool[] };

/**
 * Hides internal tools and folds every run of 2+ consecutive tool calls into one collapsible row,
 * so a team lead's turn reads as messages, not as a log.
 */
export function toRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  let run: Tool[] = [];
  const flush = (): void => {
    if (run.length === 1 && run[0]) rows.push({ kind: 'item', item: run[0] });
    else if (run.length > 1 && run[0]) rows.push({ kind: 'tools', key: run[0].key, tools: run });
    run = [];
  };
  for (const it of items) {
    if (it.kind === 'tool') {
      if (!HIDDEN_TOOLS.has(it.name)) run.push(it);
      continue;
    }
    flush();
    rows.push({ kind: 'item', item: it });
  }
  flush();
  return rows;
}
