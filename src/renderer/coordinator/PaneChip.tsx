import { AgentIcon } from '../components/AgentIcon.js';
import { statusDot } from '../panes/agent/status.js';
import { useStore } from '../state/store.js';

const KIND_LABEL = { terminal: 'terminal', note: 'nota', label: 'título', agent: 'agente' } as const;

/** `[[painel:N]]` in a coordinator answer: CLI icon, truncated title and status; a click shows the pane. */
export function PaneChip({ projectId, number }: { projectId: string; number: number }) {
  const pane = useStore((s) => (s.panes[projectId] ?? []).find((p) => p.number === number && !p.hidden));
  const status = useStore((s) => (pane ? s.agentStatus[pane.id] : undefined));
  const focusPane = useStore((s) => s.focusPane);
  if (!pane) return <span className="coord-chip missing" title="Painel não existe mais">painel {number}</span>;
  return (
    <button
      type="button"
      className="coord-chip"
      title={`${pane.title} · painel ${number}`}
      onClick={() => focusPane(projectId, pane.id)}
    >
      {pane.kind === 'agent' ? <AgentIcon agent={pane.config.agent} size={12} /> : <span className="coord-chip-kind">{KIND_LABEL[pane.kind]}</span>}
      <span className="coord-chip-title">{pane.title}</span>
      {pane.kind === 'agent' && <span className={`coord-dot ${status ? statusDot(status) : 'off'}`} />}
    </button>
  );
}
