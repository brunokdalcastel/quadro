import { useEffect, useState } from 'react';
import type { AgentId, Pane } from '../../shared/types.js';
import { AGENT_NAME, AgentIcon } from '../components/AgentIcon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';

const IDS: AgentId[] = ['claude', 'codex', 'antigravity'];
const KIND_OF: Record<AgentId, 'claude' | 'codex' | 'agy'> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };

/** Changes the CLI/model of an agent pane (typically a team lead) and restarts it. */
export function SwitchAgentDialog({ paneId }: { paneId: string }) {
  const pane = useStore((s) => Object.values(s.panes).flat().find((p) => p.id === paneId));
  const close = useStore((s) => s.setSwitchPaneId);
  const setError = useStore((s) => s.setError);
  const cfg = pane && pane.kind === 'agent' ? (pane as Extract<Pane, { kind: 'agent' }>).config : undefined;
  const [agent, setAgent] = useState<AgentId>(cfg?.agent ?? 'claude');
  const [model, setModel] = useState(cfg && cfg.agent === agent ? (cfg.model ?? '') : '');
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void daemon.call('agent.models', { kind: KIND_OF[agent] }).then(setModels).catch(() => setModels([]));
  }, [agent]);

  if (!pane || !cfg) return null;
  const changedCli = agent !== cfg.agent;
  const isLead = cfg.role === 'master';

  const apply = async (): Promise<void> => {
    setBusy(true);
    try {
      await daemon.call('agent.switch', { paneId, agent, ...(model.trim() !== '' && { model: model.trim() }) });
      close(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onPointerDown={() => close(null)}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Trocar LLM{isLead ? ' do líder de time' : ''}</h2>
        <p className="muted">
          {pane.title} · agora usa {AGENT_NAME[cfg.agent]} ({cfg.model ?? 'modelo padrão'})
        </p>
        <div className="sw-options">
          {IDS.map((id) => (
            <button
              key={id}
              className={`sw-option${agent === id ? ' active' : ''}`}
              onClick={() => {
                setAgent(id);
                setModel(id === cfg.agent ? (cfg.model ?? '') : '');
              }}
            >
              <AgentIcon agent={id} size={22} />
              {AGENT_NAME[id]}
            </button>
          ))}
        </div>
        <label className="field">
          Modelo (opcional)
          <input list="quadro-switch-models" value={model} onChange={(e) => setModel(e.target.value)} placeholder="padrão do CLI" />
          <datalist id="quadro-switch-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <small className="muted">
          {changedCli
            ? 'A conversa anterior não passa para o novo LLM (cada CLI guarda a sua). O histórico continua visível e o time continua ligado' + (isLead ? '; o novo líder é avisado para olhar quem está no time.' : '.')
            : 'Mesmo CLI: a conversa é retomada com o novo modelo.'}
        </small>
        <div className="ag-actions">
          <button className="primary" disabled={busy} onClick={() => void apply()}>
            {busy ? 'Trocando…' : 'Trocar e reiniciar'}
          </button>
          <button onClick={() => close(null)}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}
