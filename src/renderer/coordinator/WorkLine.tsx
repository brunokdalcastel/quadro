import { useState } from 'react';
import { Icon } from '../components/Icon.js';
import { ItemView, type ItemContext } from '../panes/agent/ItemView.js';
import { fmtDuration } from '../panes/agent/items/TurnEnd.js';
import type { WorkRow } from './turnRows.js';

function label(row: WorkRow): string {
  const head = row.running ? 'Trabalhando…' : row.durationMs !== undefined ? `Trabalhou por ${fmtDuration(row.durationMs)}` : 'Trabalhou';
  if (row.actions === 0) return head;
  return `${head} · ${row.actions === 1 ? '1 ação' : `${row.actions} ações`}`;
}

/** A turn's tool calls and intermediate messages, collapsed into one line. */
export function WorkLine({ row, ctx }: { row: WorkRow; ctx: ItemContext }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`coord-work${open ? ' open' : ''}`}>
      <button className="coord-work-head" onClick={() => setOpen((v) => !v)}>
        <Icon name="wrench" size={12} className={`ag-tool-icon${row.running ? ' running' : ''}`} />
        <span>{label(row)}</span>
        {row.failed > 0 && <span className="ag-badge-fail">{row.failed === 1 ? '1 falhou' : `${row.failed} falharam`}</span>}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} className="ag-tool-chev" />
      </button>
      {open && (
        <div className="coord-work-body">
          {row.items.map((it) => (
            <ItemView key={it.key} it={it} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  );
}
