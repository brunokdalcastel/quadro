import type { LeadEvent } from '../../../../shared/types.js';
import { AgentIcon } from '../../../components/AgentIcon.js';
import { leadPanes, leadSummary } from '../leadStatusText.js';

/** Automatic message with lead events (§C3): collapsed by default; expanding shows what the agent received. */
export function LeadStatus({ text, events, more, onPane }: { text: string; events: LeadEvent[]; more: number; onPane?: (paneId: string) => void }) {
  // A note from Quadro itself (e.g. the team was paused by its quota limit): the agent did not receive it.
  if (events.length === 0 && more === 0) return <div className="ag-item ag-notice" data-testid="ag-notice">{text}</div>;
  return (
    <details className="ag-item ag-lead">
      <summary>
        <span className="ag-lead-title">Status do líder de time</span>
        {leadPanes(events).map((p) => (
          <button
            key={p.paneId}
            type="button"
            className="ag-lead-chip"
            title={p.title}
            onClick={(ev) => {
              ev.preventDefault();
              onPane?.(p.paneId);
            }}
          >
            <AgentIcon agent={p.agent} size={12} />
            {p.number}
          </button>
        ))}
        <span className="ag-lead-sum">{leadSummary(events, more)}</span>
      </summary>
      <pre className="ag-lead-text">{text}</pre>
    </details>
  );
}
