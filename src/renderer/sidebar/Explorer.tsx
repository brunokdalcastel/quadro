import { useTeam } from '../panes/agent/TeamLimitControl.js';
import { Timeline } from '../timeline/Timeline.js';
import { TemplatesSection } from './TemplatesSection.js';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ExplorerPrefs } from '../../shared/protocol.js';
import type { Pane } from '../../shared/types.js';
import { AgentIcon } from '../components/AgentIcon.js';
import { Icon } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { buildTree, filterNodes, moveInOrder, paneState, rowState, ROW_STATE_LABEL, sortNodes, workerRoleLabel, type ExplorerNode, type RowState } from './explorerModel.js';

const MIN_W = 220;
const MAX_W = 420;
const WIDTH_KEY = 'quadro.explorer.width';
const KIND_LABEL: Record<Pane['kind'], string> = { agent: 'agente', terminal: 'terminal', note: 'nota', label: 'título' };

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n >= MIN_W && n <= MAX_W ? n : 260;
  } catch {
    return 260;
  }
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function Dot({ state }: { state: RowState }) {
  return <span className={`ex-dot ex-dot-${state}`} title={ROW_STATE_LABEL[state]} />;
}

function PaneIcon({ pane, size = 16 }: { pane: Pane; size?: number }) {
  return pane.kind === 'agent' ? <AgentIcon agent={pane.config.agent} size={size} /> : <span className={`ex-kind ex-kind-${pane.kind}`} title={KIND_LABEL[pane.kind]} />;
}

interface RowProps {
  pane: Pane;
  projectId: string;
  state: RowState;
  depth: 0 | 1;
  /** Agents in this row (team included) that are working or waiting for approval. */
  busyCount: number;
  memberCount?: number;
  expanded?: boolean;
  onToggle?: () => void;
  drag?: { onDragStart: () => void; onDrop: () => void };
}

/** ✓ next to a team whose charter criteria all pass (0.10, G4); only the rule decides, not the lead's text. */
function LeadDoneMark({ paneId }: { paneId: string }) {
  const { info } = useTeam(paneId);
  const done = info?.done;
  if (!done) return null;
  return (
    <span className={`ex-done${done.ready ? ' ready' : ''}`} data-testid="team-done" title={done.line}>
      {done.ready ? '✓' : `${done.items.filter((i) => i.state === 'provado' || i.state === 'conferido').length}/${done.items.length}`}
    </span>
  );
}

function Row({ pane, projectId, state, depth, busyCount, memberCount, expanded, onToggle, drag }: RowProps) {
  const focusPane = useStore((s) => s.focusPane);
  const focused = useStore((s) => s.ui.focusId === pane.id);
  const renamePane = useStore((s) => s.renamePane);
  const deletePane = useStore((s) => s.deletePane);
  const setSwitchPaneId = useStore((s) => s.setSwitchPaneId);
  const setError = useStore((s) => s.setError);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dropHint, setDropHint] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const isLead = pane.kind === 'agent' && pane.config.role === 'master';

  const close = () => {
    if (busyCount > 0 && !confirming) setConfirming(true);
    else void deletePane(pane.id).finally(() => setConfirming(false));
  };

  return (
    <div
      className={`ex-row depth-${depth}${focused ? ' focused' : ''}${dropHint ? ' drop' : ''}`}
      onClick={() => !editing && focusPane(projectId, pane.id)}
      title={`#${pane.number} ${pane.title} — ${ROW_STATE_LABEL[state]}`}
      draggable={drag !== undefined && !editing}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        drag?.onDragStart();
      }}
      onDragOver={(e) => {
        if (!drag) return;
        e.preventDefault();
        setDropHint(true);
      }}
      onDragLeave={() => setDropHint(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropHint(false);
        drag?.onDrop();
      }}
    >
      {onToggle ? (
        <button
          className="ex-chevron"
          title={expanded ? 'Recolher o time' : 'Expandir o time'}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
        </button>
      ) : (
        <span className="ex-chevron-space" />
      )}
      <Dot state={state} />
      <PaneIcon pane={pane} />
      {editing ? (
        <input
          className="ex-rename"
          autoFocus
          defaultValue={pane.title}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              renamePane(pane.id, e.currentTarget.value);
              setEditing(false);
            } else if (e.key === 'Escape') setEditing(false);
          }}
          onBlur={(e) => {
            renamePane(pane.id, e.currentTarget.value);
            setEditing(false);
          }}
        />
      ) : (
        <span className="ex-title">{pane.title}</span>
      )}
      {workerRoleLabel(pane) && <span className="ex-role">{workerRoleLabel(pane)}</span>}
      {isLead && <LeadDoneMark paneId={pane.id} />}
      {memberCount !== undefined && memberCount > 0 && !confirming && <span className="ex-count">{memberCount}</span>}
      {!confirming && <span className="ex-num">#{pane.number}</span>}
      {confirming ? (
        <span className="ex-confirm" onClick={(e) => e.stopPropagation()}>
          {busyCount === 1 ? '1 trabalhando.' : `${busyCount} trabalhando.`} Fechar?
          <button className="ex-yes" onClick={close}>
            Sim
          </button>
          <button onClick={() => setConfirming(false)}>Não</button>
        </span>
      ) : (
        !editing && (
          <span className="ex-actions" onClick={(e) => e.stopPropagation()}>
            <button className="ex-act" title="Renomear" onClick={() => setEditing(true)}>
              <Icon name="pencil" size={13} />
            </button>
            {pane.kind === 'agent' && (
              <button className="ex-act" title="Trocar LLM / modelo" onClick={() => setSwitchPaneId(pane.id)}>
                <Icon name="swap" size={13} />
              </button>
            )}
            {isLead && (
              <button
                className="ex-act"
                disabled={duplicating}
                title="Duplicar time: outro líder com o mesmo prompt e uma cópia do time"
                onClick={() => {
                  setDuplicating(true);
                  void daemon
                    .call('team.duplicate', { paneId: pane.id })
                    .then((p) => focusPane(projectId, p.id))
                    .catch((e: unknown) => setError(errMsg(e)))
                    .finally(() => setDuplicating(false));
                }}
              >
                <Icon name="copy" size={13} />
              </button>
            )}
            <button className="ex-act" title={isLead && (memberCount ?? 0) > 0 ? 'Fechar o líder (os workers continuam soltos)' : 'Fechar'} onClick={close}>
              <Icon name="close" size={13} />
            </button>
          </span>
        )
      )}
    </div>
  );
}

/** Fixed first row: the project coordinator; a click opens its bar. */
function CoordinatorRow({ projectId }: { projectId: string }) {
  const paneId = useStore((s) => s.coordinatorIds[projectId]);
  const status = useStore((s) => (paneId ? s.agentStatus[paneId] : undefined));
  const unread = useStore((s) => (paneId ? s.unread[paneId] === true : false));
  const open = useStore((s) => s.coordinatorOpen[projectId] === true);
  const setCoordinatorOpen = useStore((s) => s.setCoordinatorOpen);
  const state = rowState(status, unread);
  return (
    <div
      className={`ex-row ex-coord${open ? ' focused' : ''}`}
      onClick={() => setCoordinatorOpen(projectId, !open)}
      title={open ? 'Esconder a barra do Coordenador' : 'Abrir a barra do Coordenador'}
    >
      <span className="ex-chevron-space" />
      <Dot state={state} />
      <span className="ex-coord-icon">
        <Icon name="panelRight" size={14} />
      </span>
      <span className="ex-title">Coordenador</span>
      <span className="ex-num">{ROW_STATE_LABEL[state]}</span>
    </div>
  );
}

const isBusy = (p: Pane, status: Record<string, string>): boolean => {
  const st = status[p.id];
  return p.kind === 'agent' && (st === 'working' || st === 'starting' || st === 'awaiting_approval');
};

/** Left bar: the project coordinator, then teams (lead + workers, terminals, notes) and loose panes. */
export function Explorer({ projectId }: { projectId: string }) {
  const panes = useStore((s) => s.panes[projectId]);
  const status = useStore((s) => s.agentStatus);
  const unread = useStore((s) => s.unread);
  const activity = useStore((s) => s.activity);
  const setAgentDialog = useStore((s) => s.setAgentDialog);
  const setError = useStore((s) => s.setError);
  const tab = useStore((s) => s.sidebarTab);
  const setTab = useStore((s) => s.setSidebarTab);
  const [prefs, setPrefs] = useState<ExplorerPrefs>({ manual: false, order: [] });
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [width, setWidth] = useState(readWidth);
  const dragId = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    void daemon
      .call('explorer.get', { projectId })
      .then((p) => live && setPrefs(p))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [projectId]);

  const ctx = useMemo(() => ({ status, unread, activity }), [status, unread, activity]);
  const sorted = useMemo(() => sortNodes(buildTree(panes ?? [], ctx), prefs), [panes, ctx, prefs]);
  const shown = useMemo(() => filterNodes(sorted, query), [sorted, query]);

  const savePrefs = (next: ExplorerPrefs) => {
    setPrefs(next);
    void daemon.call('explorer.set', { projectId, prefs: next }).catch((e: unknown) => setError(errMsg(e)));
  };

  const setManual = (manual: boolean) =>
    // Entering manual mode starts from the order currently on screen.
    savePrefs({ manual, order: manual && prefs.order.length === 0 ? sorted.map((n) => n.pane.id) : prefs.order });

  const dropOn = (beforeId: string | null) => {
    const id = dragId.current;
    dragId.current = null;
    if (!id) return;
    savePrefs({ manual: true, order: moveInOrder(sorted.map((n) => n.pane.id), id, beforeId) });
  };

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const startX = e.clientX;
    const startW = width;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setWidth(Math.min(MAX_W, Math.max(MIN_W, startW + ev.clientX - startX)));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const w = Math.min(MAX_W, Math.max(MIN_W, startW + ev.clientX - startX));
      try {
        localStorage.setItem(WIDTH_KEY, String(w));
      } catch {
        /* storage unavailable */
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const renderNode = (n: ExplorerNode) => {
    const team = [n.pane, ...n.members];
    const busyCount = team.filter((p) => isBusy(p, status)).length;
    const isTeam = n.pane.kind === 'agent' && n.pane.config.role === 'master';
    // While searching, teams open so the matching members show.
    const expanded = query.trim() !== '' || collapsed[n.pane.id] !== true;
    return (
      <div key={n.pane.id} className="ex-node">
        <Row
          pane={n.pane}
          projectId={projectId}
          state={n.state}
          depth={0}
          busyCount={busyCount}
          {...(isTeam && { memberCount: n.members.length })}
          {...(isTeam && n.members.length > 0 && { expanded, onToggle: () => setCollapsed((c) => ({ ...c, [n.pane.id]: expanded })) })}
          {...(prefs.manual && query.trim() === '' && { drag: { onDragStart: () => (dragId.current = n.pane.id), onDrop: () => dropOn(n.pane.id) } })}
        />
        {expanded &&
          n.members.map((m) => <Row key={m.id} pane={m} projectId={projectId} state={paneState(m, ctx)} depth={1} busyCount={isBusy(m, status) ? 1 : 0} />)}
      </div>
    );
  };

  return (
    <aside className="explorer" style={{ width }}>
      <div className="ex-tabs" role="tablist">
        <button role="tab" className={`ex-tab${tab === 'teams' ? ' on' : ''}`} aria-selected={tab === 'teams'} onClick={() => setTab('teams')}>
          Times
        </button>
        <button role="tab" className={`ex-tab${tab === 'timeline' ? ' on' : ''}`} aria-selected={tab === 'timeline'} data-testid="tab-timeline" onClick={() => setTab('timeline')}>
          Linha do tempo
        </button>
      </div>
      {tab === 'timeline' ? (
        <Timeline projectId={projectId} />
      ) : (
      <>
      <div className="ex-head">
        <span className="ex-head-title">Times</span>
        <select
          className="ex-mode"
          value={prefs.manual ? 'manual' : 'status'}
          onChange={(e) => setManual(e.target.value === 'manual')}
          title="Ordem das linhas"
        >
          <option value="status">Por status</option>
          <option value="manual">Ordem manual</option>
        </select>
        <button className="ex-act" title="Novo time (líder)" onClick={() => setAgentDialog({ x: 80, y: 80, team: true })}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      <CoordinatorRow projectId={projectId} />
      <label className="ex-search">
        <Icon name="search" size={13} />
        <input value={query} placeholder="Buscar por nome ou nº" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
      </label>
      <div
        className="ex-list"
        onDragOver={(e) => prefs.manual && e.preventDefault()}
        onDrop={(e) => {
          if (e.target === e.currentTarget) dropOn(null);
        }}
      >
        {shown.map(renderNode)}
        {sorted.length === 0 && (
          <div className="ex-empty">
            <p>Nenhum time neste projeto ainda.</p>
            <button className="primary" onClick={() => setAgentDialog({ x: 80, y: 80, team: true })}>
              Novo time
            </button>
          </div>
        )}
        {sorted.length > 0 && shown.length === 0 && <div className="ex-empty">Nada encontrado para “{query}”.</div>}
      </div>
      <TemplatesSection projectId={projectId} />
      </>
      )}
      <div className="ex-resize" onPointerDown={startResize} title="Arraste para ajustar a largura" />
    </aside>
  );
}
