import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { effectiveContext, type AgentId, type AgentStatus, type Pane } from '../../../shared/types.js';
import { AGENT_NAME, AgentIcon } from '../../components/AgentIcon.js';
import { Icon } from '../../components/Icon.js';
import type { FrameControls } from '../../canvas/PaneFrame.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';
import { STATUS_LABEL, type Dot } from './status.js';
import type { TeamInfo } from '../../../shared/protocol.js';
import { TeamLimitControl } from './TeamLimitControl.js';
import { TeamRulesControl } from './TeamRulesControl.js';
import { TeamPillarsControl } from './TeamPillarsControl.js';
import { TeamReviewControl } from './TeamReviewControl.js';
import { taskLine } from '../../../shared/tokens.js';
import { HandoffChip } from './HandoffChip.js';
import { workerRoleLabel } from '../../sidebar/explorerModel.js';
import { ContextSelect } from './ContextSelect.js';
import { ContextMeter, type ContextFill } from './ContextMeter.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;

const KIND_OF: Record<AgentId, 'claude' | 'codex' | 'agy'> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
export const MODE_LABEL: Record<string, string> = { auto: 'Automático', ask: 'Pedir aprovação', acceptEdits: 'Aceitar edições', bypass: 'Sem perguntar' };
export const ROLE_LABEL: Partial<Record<AgentData['config']['role'], string>> = { master: 'Líder de time', coordinator: 'Coordenador' };

interface HeaderProps {
  pane: AgentData;
  status: AgentStatus;
  dot: Dot;
  frame: FrameControls;
  busy: boolean;
  canRestart: boolean;
  /** Context fill of the current conversation (0.9). */
  context?: ContextFill | undefined;
  onInterrupt(): void;
  onRestart(): void;
  /** The conversation was cleared: the pane reloads an empty transcript. */
  onCleared(): void;
}

/** One-line header that also drags the pane: icon, title, role, status and actions. */
export function AgentHeader({ pane, status, dot, frame, busy, canRestart, context, onInterrupt, onRestart, onCleared }: HeaderProps) {
  const renamePane = useStore((s) => s.renamePane);
  const setSwitchPaneId = useStore((s) => s.setSwitchPaneId);
  const exportConversation = useStore((s) => s.exportConversation);
  const setTemplateDialog = useStore((s) => s.setTemplateDialog);
  const [editing, setEditing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const role = ROLE_LABEL[pane.config.role];
  const stop = (e: React.PointerEvent): void => e.stopPropagation();
  const ended = status === 'exited' || status === 'error';

  return (
    <div
      className="ag-head"
      onPointerDown={(e) => {
        if (e.shiftKey) {
          e.stopPropagation();
          frame.toggleSelect();
          return;
        }
        frame.dragStart(e);
      }}
      onPointerMove={frame.dragMove}
      onPointerUp={frame.dragEnd}
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) frame.toggleMaximize();
      }}
    >
      <span title={`${AGENT_NAME[pane.config.agent]} · painel ${pane.number}`}>
        <AgentIcon agent={pane.config.agent} size={15} />
      </span>
      {editing ? (
        <input
          className="ag-head-input"
          autoFocus
          defaultValue={pane.title}
          onPointerDown={stop}
          onBlur={(e) => {
            setEditing(false);
            renamePane(pane.id, e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setEditing(false);
          }}
        />
      ) : (
        <span className="ag-head-title" onDoubleClick={() => setEditing(true)} title="Duplo clique para renomear">
          {pane.title}
        </span>
      )}
      {role && <span className="ag-chip ag-chip-role">{role}</span>}
      {pane.config.role === 'worker' && (
        <span className="ag-chip ag-chip-role" data-testid="worker-role-chip">
          {workerRoleLabel(pane) ?? 'implementa'}
        </span>
      )}
      {pane.config.role === 'worker' && <HandoffChip paneId={pane.id} />}
      {pane.config.worktree && (
        <span className="ag-chip ag-chip-wt" data-testid="worktree-chip" title={`Worktree git: ${pane.config.worktree.path}`}>
          worktree · {pane.config.worktree.branch}
        </span>
      )}
      {effectiveContext(pane.config) === 'lean' && (
        <span className="ag-chip ag-chip-lean" data-testid="lean-chip" title="Sem skills e sem os MCPs do usuário">
          enxuto
        </span>
      )}
      <span className={`ag-chip ag-chip-status ${dot}`}>{STATUS_LABEL[status]}</span>
      <ContextMeter context={context} />
      <span className="ag-head-spacer" />
      <div className="ag-head-actions" onPointerDown={stop}>
        <button className="ag-icon-btn" title={frame.maximized ? 'Restaurar (Esc)' : 'Maximizar'} onClick={frame.toggleMaximize}>
          <Icon name={frame.maximized ? 'restore' : 'expand'} size={14} />
        </button>
        <button className="ag-icon-btn" title="Trocar LLM" onClick={() => setSwitchPaneId(pane.id)}>
          <Icon name="swap" size={14} />
        </button>
        {busy ? (
          <button className="ag-icon-btn" title="Interromper" disabled={status === 'starting'} onClick={onInterrupt}>
            <Icon name="stop" size={14} />
          </button>
        ) : (
          <button
            className="ag-icon-btn"
            title={ended && pane.config.sessionId !== undefined ? 'Retomar' : 'Reiniciar'}
            disabled={!canRestart || (!ended && status !== 'idle')}
            onClick={onRestart}
          >
            <Icon name={ended ? 'play' : 'history'} size={14} />
          </button>
        )}
        <button className="ag-icon-btn" title="Limpar conversa…" data-testid="clear-conversation" onClick={() => setConfirmClear(true)}>
          <Icon name="eraser" size={14} />
        </button>
        <button className="ag-icon-btn" title="Exportar conversa (Markdown)…" data-testid="export-md" onClick={() => void exportConversation(pane.id)}>
          <Icon name="download" size={14} />
        </button>
        {pane.config.role === 'master' && (
          <button
            className="ag-icon-btn"
            title="Salvar como modelo…"
            data-testid="save-template"
            onClick={() => setTemplateDialog({ mode: 'save', leadPaneId: pane.id, name: pane.title })}
          >
            <Icon name="bookmark" size={14} />
          </button>
        )}
        <button className="ag-icon-btn" title="Fechar" onClick={frame.close}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {confirmClear && (
        <ConfirmClear
          pane={pane}
          onNo={() => setConfirmClear(false)}
          onDone={() => {
            setConfirmClear(false);
            onCleared();
          }}
        />
      )}
    </div>
  );
}

/** Confirms "Limpar conversa"; on a team lead it says how many workers will be closed. */
function ConfirmClear({ pane, onNo, onDone }: { pane: AgentData; onNo: () => void; onDone: () => void }) {
  const setError = useStore((s) => s.setError);
  const pushNotice = useStore((s) => s.pushNotice);
  const workers = useStore((s) =>
    pane.config.role === 'master'
      ? (s.panes[pane.projectId] ?? []).filter((p) => p.kind === 'agent' && p.ownerPaneId === pane.id && p.config.role === 'worker').length
      : 0,
  );
  const [working, setWorking] = useState(false);
  const clear = (): void => {
    setWorking(true);
    daemon
      .call('agent.clear', { paneId: pane.id })
      .then((r) => {
        for (const wt of r.keptWorktrees) pushNotice(`Worktree com mudanças mantida: ${wt.path} (${wt.branch})`);
        onDone();
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setWorking(false);
      });
  };
  return createPortal(
    <div className="modal-backdrop" onPointerDown={working ? undefined : onNo}>
      <div className="modal" data-testid="clear-confirm" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Limpar conversa</h2>
        <p>
          O agente para e o painel fica vazio; a próxima mensagem começa uma sessão nova. A conversa atual continua na busca (Ctrl+K) e pode
          ser retomada em Novo agente → sessões anteriores.
        </p>
        {workers > 0 && (
          <p>
            {workers === 1 ? 'O worker deste time também será fechado.' : `Os ${workers} workers deste time também serão fechados.`}
          </p>
        )}
        <div className="modal-actions">
          <button disabled={working} onClick={onNo}>
            Cancelar
          </button>
          <button className="danger" data-testid="clear-confirm-yes" disabled={working} onClick={clear}>
            {working ? 'Limpando…' : 'Limpar'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Footer: model and permission mode (both restart the agent through agent.switch) and the pane number. */
export function AgentFooter({ pane, busy, team }: { pane: AgentData; busy: boolean; team?: { info: TeamInfo | undefined; reload: () => void } }) {
  const setError = useStore((s) => s.setError);
  const [models, setModels] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const { agent, model, permissionMode } = pane.config;

  useEffect(() => {
    void daemon.call('agent.models', { kind: KIND_OF[agent] }).then(setModels).catch(() => setModels([]));
  }, [agent]);

  const switchTo = (next: { model?: string; permissionMode?: string }): void => {
    setSaving(true);
    const m = next.model ?? model;
    void daemon
      .call('agent.switch', {
        paneId: pane.id,
        agent,
        ...(m !== undefined && m !== '' && { model: m }),
        permissionMode: next.permissionMode ?? permissionMode,
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSaving(false));
  };

  const options = model !== undefined && !models.includes(model) ? [model, ...models] : models;
  const locked = busy || saving;
  return (
    <div className="ag-foot">
      <AgentIcon agent={agent} size={13} />
      <select
        className="ag-foot-select"
        value={model ?? ''}
        disabled={locked}
        title={locked ? 'Espere o agente terminar para trocar' : 'Modelo (reinicia o agente e retoma a conversa)'}
        onChange={(e) => switchTo({ model: e.target.value })}
      >
        <option value="">Modelo padrão</option>
        {options.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      <span className="ag-foot-sep" />
      <select
        className="ag-foot-select"
        value={permissionMode}
        disabled={locked}
        title={locked ? 'Espere o agente terminar para trocar' : 'Modo de permissão'}
        onChange={(e) => switchTo({ permissionMode: e.target.value })}
      >
        {Object.entries(MODE_LABEL).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
        {MODE_LABEL[permissionMode] === undefined && <option value={permissionMode}>{permissionMode}</option>}
      </select>
      <span className="ag-foot-sep" />
      <ContextSelect pane={pane} busy={busy} />
      {team && pane.config.role === 'master' && (
        <>
          <span className="ag-foot-sep" />
          <TeamLimitControl pane={pane} info={team.info} onChange={team.reload} />
          <TeamRulesControl pane={pane} info={team.info} onChange={team.reload} />
          <TeamPillarsControl pane={pane} info={team.info} onOpen={team.reload} />
          <TeamReviewControl pane={pane} info={team.info} onChange={team.reload} />
          {team.info?.task && (
            <span className="ag-foot-task" data-testid="task-tokens" title="Tokens da tarefa atual do time (líder e workers): entrada não cacheada, escrita de cache e saída.">
              {taskLine(team.info.task)}
            </span>
          )}
        </>
      )}
      <span className="ag-head-spacer" />
      <span className="ag-foot-num">painel {pane.number}</span>
    </div>
  );
}
