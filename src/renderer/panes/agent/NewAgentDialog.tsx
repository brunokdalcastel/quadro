import { useEffect, useState } from 'react';
import { effectiveContext, type AgentId, type ContextProfile } from '../../../shared/types.js';
import { contextTitle } from './contextLabels.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

interface Closed {
  sessionId: string;
  agent: AgentId;
  model?: string | undefined;
  title: string;
  closedAt: number;
}

const AGENTS: { id: AgentId; label: string; ready: boolean }[] = [
  { id: 'claude', label: 'Claude Code', ready: true },
  { id: 'codex', label: 'Codex', ready: true },
  { id: 'antigravity', label: 'Antigravity', ready: true },
];
const KIND_OF: Record<AgentId, 'claude' | 'codex' | 'agy'> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };

interface Props {
  projectId: string;
  at: { x: number; y: number };
  /** "Novo time": the agent is created as a team lead (master). */
  team?: boolean;
  onClose: () => void;
}

export function NewAgentDialog({ projectId, at, team = false, onClose }: Props) {
  const createPane = useStore((s) => s.createPane);
  const [agent, setAgent] = useState<AgentId>('claude');
  const [model, setModel] = useState('');
  const [role, setRole] = useState<'master' | 'solo'>(team ? 'master' : 'solo');
  const [mode, setMode] = useState<'auto' | 'ask' | 'acceptEdits' | 'bypass'>('auto');
  const [context, setContext] = useState<ContextProfile | 'default'>('default');
  const [resume, setResume] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [sessions, setSessions] = useState<Closed[]>([]);
  const [isolate, setIsolate] = useState(false);
  const [git, setGit] = useState<{ available: boolean; reason?: string | undefined }>({ available: false, reason: 'verificando…' });

  useEffect(() => {
    void daemon
      .call('agent.models', { kind: KIND_OF[agent] })
      .then(setModels)
      .catch(() => setModels([]));
  }, [agent]);
  useEffect(() => {
    void daemon
      .call('agent.sessions', { projectId })
      .then(setSessions)
      .catch(() => setSessions([]));
  }, [projectId]);
  useEffect(() => {
    void daemon
      .call('git.available', { projectId })
      .then(setGit)
      .catch(() => setGit({ available: false, reason: 'não foi possível consultar o git' }));
  }, [projectId]);

  const resumable = sessions.filter((s) => s.agent === agent);

  const create = async (): Promise<void> => {
    const m = model.trim();
    const picked = resumable.find((s) => s.sessionId === resume);
    const pane = await createPane({
      projectId,
      kind: 'agent',
      ...(picked && { title: picked.title }),
      rect: { x: at.x, y: at.y, w: 560, h: 520 },
      config: {
        agent,
        role,
        permissionMode: mode,
        ...(context !== 'default' && { context }),
        ...(m !== '' && { model: m }),
        ...(picked && { sessionId: picked.sessionId }),
      },
      ...(isolate && !picked && git.available && { isolate: true }),
    });
    if (pane) onClose();
  };

  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <h2>{team ? 'Novo time' : 'Novo agente'}</h2>
        {team && <p className="muted">O líder de time cria workers do Claude, Codex e Antigravity, distribui as tarefas e junta os resultados. Peça o que quer e ele monta o time.</p>}
        <label className="field">
          Agente
          <select
            value={agent}
            onChange={(e) => {
              setAgent(e.target.value as AgentId);
              setResume('');
            }}
          >
            {AGENTS.map((a) => (
              <option key={a.id} value={a.id} disabled={!a.ready}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Modelo (opcional)
          <input list="quadro-models" value={model} onChange={(e) => setModel(e.target.value)} placeholder="padrão do CLI" />
          <datalist id="quadro-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        {!team && (
        <label className="field">
          Papel
          <select value={role} onChange={(e) => setRole(e.target.value as 'master' | 'solo')}>
            <option value="solo">Solo</option>
            <option value="master">Líder de time (comanda workers)</option>
          </select>
        </label>
        )}
        <label className="field">
          Permissões
          <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="auto">Automático (pergunta só o arriscado)</option>
            <option value="ask">Perguntar sempre</option>
            <option value="acceptEdits">Aceitar edições</option>
            <option value="bypass">Sem perguntar (perigoso)</option>
          </select>
        </label>
        {mode === 'bypass' && <small className="warn">O agente poderá executar comandos e editar arquivos sem aprovação.</small>}
        <label className="field" title={contextTitle(agent, false)}>
          Contexto
          <select data-testid="new-agent-context" value={context} onChange={(e) => setContext(e.target.value as typeof context)}>
            <option value="default">Padrão ({effectiveContext({ role }) === 'lean' ? 'enxuto' : 'completo'})</option>
            <option value="full">Completo (skills e MCPs do usuário)</option>
            <option value="lean">Enxuto (sem skills e sem MCPs do usuário)</option>
          </select>
        </label>
        <label className="field">
          Retomar sessão
          <select value={resume} onChange={(e) => setResume(e.target.value)}>
            <option value="">Nova sessão</option>
            {resumable.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>
                {s.title} · {new Date(s.closedAt).toLocaleString()}
              </option>
            ))}
          </select>
        </label>
        <label className="field-check" title={git.available ? 'Cria uma pasta e um branch quadro/… só deste agente, ao lado do repositório. O merge fica com você.' : git.reason}>
          <input
            type="checkbox"
            data-testid="new-agent-isolate"
            checked={isolate && git.available && resume === ''}
            disabled={!git.available || resume !== ''}
            onChange={(e) => setIsolate(e.target.checked)}
          />
          Isolar em worktree git (pasta e branch próprios)
        </label>
        <div className="ag-actions">
          <button className="primary" data-testid="new-agent-create" onClick={() => void create()}>
            {team ? 'Criar líder de time' : 'Criar'}
          </button>
          <button onClick={onClose}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}
