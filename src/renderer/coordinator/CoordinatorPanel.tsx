import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ClosedSession, Suggestion } from '../../shared/protocol.js';
import { effectiveContext, type Pane } from '../../shared/types.js';
import { emptySlashMenuText } from '../panes/agent/contextLabels.js';
import { Icon } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { Composer, type ComposerHandle } from '../panes/agent/Composer.js';
import { useSlashCommands } from '../panes/agent/useSlashCommands.js';
import { ItemView, type ItemContext } from '../panes/agent/ItemView.js';
import { usePaneName, usePromptRequest } from '../panes/agent/AgentPane.js';
import { fmtStamp } from '../panes/agent/items/TurnEnd.js';
import { STATUS_LABEL, statusDot } from '../panes/agent/status.js';
import { useTranscript } from '../panes/agent/useTranscript.js';
import { ContextHint } from '../panes/agent/ContextMeter.js';
import { FindBar, usePaneFind } from '../search/FindBar.js';
import { useStore } from '../state/store.js';
import { CoordinatorFooter } from './CoordinatorFooter.js';
import { HeldBanner, useTeam } from '../panes/agent/TeamLimitControl.js';
import { useRevealRequest } from '../search/useReveal.js';
import { PaneChip } from './PaneChip.js';
import { turnRows } from './turnRows.js';
import { WorkLine } from './WorkLine.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;
const WIDTH_KEY = 'quadro.coordinator.width';
const MIN_W = 320;
const MAX_W = 640;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n >= MIN_W && n <= MAX_W ? n : 380;
  } catch {
    return 380;
  }
}

/** Right-hand bar of the project coordinator (§C5): chat, history, suggestions, CLI/model and mode. */
export function CoordinatorPanel({ projectId }: { projectId: string }) {
  const paneId = useStore((s) => s.coordinatorIds[projectId]);
  const pane = useStore((s) => (paneId ? (s.panes[projectId] ?? []).find((p): p is AgentData => p.id === paneId && p.kind === 'agent') : undefined));
  const setOpen = useStore((s) => s.setCoordinatorOpen);
  const setError = useStore((s) => s.setError);
  const exportConversation = useStore((s) => s.exportConversation);
  const [width, setWidth] = useState(readWidth);
  const [expanded, setExpanded] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Bumped after a new/resumed conversation so the chat reloads from scratch. */
  const [epoch, setEpoch] = useState(0);
  const [switching, setSwitching] = useState(false);
  const historyRequested = useStore((s) => s.coordHistoryRequest[projectId] === true);
  useEffect(() => {
    if (!historyRequested) return;
    useStore.getState().clearCoordinatorHistoryRequest(projectId);
    setHistoryOpen(true);
  }, [historyRequested, projectId]);

  // Restored as open from a previous run: make sure the coordinator exists.
  useEffect(() => {
    if (!paneId) setOpen(projectId, true);
  }, [paneId, projectId, setOpen]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (expanded) return;
    const startX = e.clientX;
    const startW = width;
    const clamp = (x: number) => Math.min(MAX_W, Math.max(MIN_W, startW - (x - startX)));
    const move = (ev: PointerEvent) => setWidth(clamp(ev.clientX));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try {
        localStorage.setItem(WIDTH_KEY, String(clamp(ev.clientX)));
      } catch {
        /* storage unavailable */
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const switchConversation = (call: () => Promise<unknown>) => {
    setSwitching(true);
    setHistoryOpen(false);
    void call()
      .then(() => setEpoch((n) => n + 1))
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setSwitching(false));
  };

  return (
    <aside className={`coord${expanded ? ' expanded' : ''}`} style={expanded ? undefined : { width }}>
      <div className="coord-resize" onPointerDown={startResize} title="Arraste para ajustar a largura" />
      <div className="coord-head">
        <span className="coord-title">Coordenador</span>
        <span className="ag-head-spacer" />
        <button
          className="ag-icon-btn"
          title="Nova conversa"
          disabled={!pane || switching}
          onClick={() => switchConversation(() => daemon.call('coordinator.newConversation', { projectId }))}
        >
          <Icon name="plus" size={14} />
        </button>
        <button className="ag-icon-btn" title={expanded ? 'Recolher (Esc)' : 'Expandir'} onClick={() => setExpanded((v) => !v)}>
          <Icon name={expanded ? 'restore' : 'expand'} size={14} />
        </button>
        <button
          className={`ag-icon-btn${historyOpen ? ' active' : ''}`}
          title="Conversas anteriores"
          disabled={!pane || switching}
          onClick={() => setHistoryOpen((v) => !v)}
        >
          <Icon name="history" size={14} />
        </button>
        <button className="ag-icon-btn" title="Exportar conversa (Markdown)…" disabled={!pane} onClick={() => pane && void exportConversation(pane.id)}>
          <Icon name="download" size={14} />
        </button>
        <button className="ag-icon-btn" title="Fechar" onClick={() => setOpen(projectId, false)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {historyOpen && (
        <History
          projectId={projectId}
          onPick={(sessionId) => switchConversation(() => daemon.call('coordinator.resume', { projectId, sessionId }))}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {pane && !switching ? (
        <CoordinatorChat key={`${pane.id}:${epoch}`} pane={pane} />
      ) : (
        <div className="coord-empty">{switching ? 'Trocando de conversa…' : 'Preparando o Coordenador…'}</div>
      )}
    </aside>
  );
}

function History({ projectId, onPick, onClose }: { projectId: string; onPick(sessionId: string): void; onClose(): void }) {
  const [list, setList] = useState<ClosedSession[] | undefined>();
  const setError = useStore((s) => s.setError);
  useEffect(() => {
    void daemon
      .call('coordinator.history', { projectId })
      .then(setList)
      .catch((e: unknown) => {
        setError(errMsg(e));
        setList([]);
      });
  }, [projectId, setError]);
  return (
    <div className="coord-history">
      <div className="coord-history-head">
        <span>Conversas anteriores</span>
        <button className="ag-icon-btn" title="Fechar" onClick={onClose}>
          <Icon name="close" size={12} />
        </button>
      </div>
      {list === undefined && <div className="coord-history-empty">carregando…</div>}
      {list?.length === 0 && <div className="coord-history-empty">Nenhuma conversa anterior.</div>}
      {list?.map((s) => (
        <button key={s.sessionId} className="coord-history-item" onClick={() => onPick(s.sessionId)} title={s.title}>
          <span className="coord-history-date">{fmtStamp(s.closedAt)}</span>
          <span className="coord-history-title">{s.title}</span>
        </button>
      ))}
    </div>
  );
}

const STARTERS: { label: string; prompt: string; send: boolean }[] = [
  { label: 'O que está rodando?', prompt: 'O que está rodando agora? Resuma cada time em uma linha.', send: true },
  { label: 'Crie um time para…', prompt: 'Crie um time para ', send: false },
  { label: 'Resuma o andamento dos times', prompt: 'Resuma o andamento dos times: o que já foi feito, o que falta e o que está travado.', send: true },
];

function CoordinatorChat({ pane }: { pane: AgentData }) {
  const projectId = pane.projectId;
  const focusPane = useStore((s) => s.focusPane);
  const setError = useStore((s) => s.setError);
  const paneName = usePaneName(projectId);
  const t = useTranscript(pane.id, { autoStart: 'always', sessionId: pane.config.sessionId });
  const team = useTeam(pane.id);
  const composer = useRef<ComposerHandle>(null);
  const leanNote = emptySlashMenuText(pane.config.agent, effectiveContext(pane.config));
  const commands = useSlashCommands(pane.id, pane.config.agent);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  useRevealRequest(pane.id, t);
  // Ctrl+F belongs to the bar when the last click (or the key) was inside it.
  const bar = useRef<HTMLElement | null>(null);
  useEffect(() => {
    bar.current = t.scroller.current?.closest('.coord') ?? null;
  });
  const find = usePaneFind(pane.id, t.items, t.scroller, bar);
  usePromptRequest(pane.id, composer);

  useEffect(() => {
    let live = true;
    void daemon
      .call('coordinator.suggestions', { projectId })
      .then((s) => live && setSuggestions(s))
      .catch(() => undefined);
    const off = daemon.on('coordinator.suggestions', (m) => {
      if (m.projectId === projectId) setSuggestions(m.suggestions);
    });
    return () => {
      live = false;
      off();
    };
  }, [projectId]);

  const paneRef = useCallback((n: number) => <PaneChip projectId={projectId} number={n} />, [projectId]);
  const ctx: ItemContext = { pending: t.pending, paneName, decide: t.decide, onPane: (id) => focusPane(projectId, id), paneRef, openCommand: (id, seq) => { focusPane(projectId, id); useStore.getState().revealItem(id, seq !== undefined ? { seq } : {}); } };

  const sendText = (text: string) => {
    void t.send(text, []).catch(() => composer.current?.setDraft(text));
  };
  const dismissSuggestions = () => {
    setSuggestions([]);
    void daemon.call('coordinator.clearSuggestions', { projectId }).catch((e: unknown) => setError(errMsg(e)));
  };

  const rows = turnRows(t.items);
  const empty = t.ready && t.items.length === 0;
  const showSuggestions = suggestions.length > 0 && !t.busy && t.canSend;

  return (
    <>
      <div className="coord-status">
        <span className={`coord-dot ${statusDot(t.status)}`} />
        <span>{STATUS_LABEL[t.status]}</span>
        <span className="ag-head-spacer" />
        {t.busy && (
          <button className="ag-icon-btn" title="Interromper" disabled={t.status === 'starting'} onClick={t.interrupt}>
            <Icon name="stop" size={13} />
          </button>
        )}
        {(t.status === 'exited' || t.status === 'error') && (
          <button className="ag-icon-btn" title="Retomar" disabled={!t.ready} onClick={t.restart}>
            <Icon name="play" size={13} />
          </button>
        )}
      </div>
      {find.open && <FindBar find={find} />}
      <div className="ag-list coord-list" ref={t.scroller} onScroll={t.onScroll}>
        {!t.ready && <div className="pane-placeholder">…</div>}
        {t.hasMore && <div className="ag-turn">carregando mensagens anteriores…</div>}
        {empty && (
          <div className="coord-intro">
            <p>
              Eu cuido dos times deste projeto: crio líderes de time, mando mensagens a eles, sigo o andamento e aviso quando algo
              terminar ou precisar de você. Não escrevo código; os times escrevem.
            </p>
            <div className="coord-suggestions">
              {STARTERS.map((s) => (
                <button
                  key={s.label}
                  className="coord-suggestion"
                  disabled={!t.canSend}
                  onClick={() => (s.send ? sendText(s.prompt) : composer.current?.setDraft(s.prompt))}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {rows.map((row) =>
          row.kind === 'work' ? (
            <div className="ag-row" key={row.key}>
              <WorkLine row={row} ctx={ctx} />
            </div>
          ) : (
            <div className="ag-row" key={row.item.key} data-item-key={row.item.key} data-seq={row.item.seq}>
              <ItemView it={row.item} ctx={ctx} />
            </div>
          ),
        )}
      </div>
      {showSuggestions && (
        <div className="coord-suggestions coord-next">
          {suggestions.map((s) => (
            <button key={s.label} className="coord-suggestion" title={s.prompt} onClick={() => sendText(s.prompt)}>
              {s.label}
            </button>
          ))}
          <button className="ag-icon-btn" title="Dispensar sugestões" onClick={dismissSuggestions}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      <ContextHint paneId={pane.id} sessionId={pane.config.sessionId} context={t.context} action="Nova conversa" />
      <HeldBanner paneId={pane.id} info={team.info} onChange={team.reload} />
      <Composer
        ref={composer}
        disabled={!t.canSend}
        placeholder="Mensagem para o Coordenador…"
        disabledPlaceholder={STATUS_LABEL[t.status]}
        onSend={t.send}
        commands={leanNote ? [] : commands}
        emptyMenuText={leanNote}
      />
      <CoordinatorFooter pane={pane} busy={t.busy} team={team} context={t.context} />
    </>
  );
}
