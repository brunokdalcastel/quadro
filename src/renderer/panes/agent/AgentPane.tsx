import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { STATUS_LABEL, statusDot } from './status.js';
import { effectiveContext, type Pane } from '../../../shared/types.js';
import { emptySlashMenuText } from './contextLabels.js';
import { useStore } from '../../state/store.js';
import { daemon } from '../../daemon/client.js';
import { ToolGroup } from './items/ToolCall.js';
import { toRows } from './toolLabels.js';
import type { FrameControls } from '../../canvas/PaneFrame.js';
import { AgentFooter, AgentHeader } from './AgentChrome.js';
import { Composer, type ComposerHandle } from './Composer.js';
import { ItemView, type ItemContext } from './ItemView.js';
import { useTranscript } from './useTranscript.js';
import { ContextHint } from './ContextMeter.js';
import { useSlashCommands } from './useSlashCommands.js';
import { ChangesView, useChangesSummary } from './ChangesView.js';
import { HeldBanner, useTeam } from './TeamLimitControl.js';
import { useWorkerGuard, WorkerGuardBanner } from './WorkerGuardBanner.js';
import { FindBar, usePaneFind } from '../../search/FindBar.js';
import { useRevealRequest } from '../../search/useReveal.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;

/** Tool labels name panes by title, never by internal id. */
export function usePaneName(projectId: string): (ref: string) => string | undefined {
  const projectPanes = useStore((s) => s.panes[projectId]);
  return useCallback(
    (ref: string): string | undefined => {
      const list = projectPanes ?? [];
      const p = list.find((x) => x.id === ref) ?? (/^\d+$/.test(ref) ? list.find((x) => x.number === Number(ref)) : undefined);
      return p?.title;
    },
    [projectPanes],
  );
}

export function AgentPane({ pane, frame }: { pane: AgentData; frame: FrameControls }) {
  // Clearing the conversation remounts the view, so the transcript reloads empty.
  const [epoch, setEpoch] = useState(0);
  return <AgentPaneView key={epoch} pane={pane} frame={frame} onCleared={() => setEpoch((n) => n + 1)} />;
}

function AgentPaneView({ pane, frame, onCleared }: { pane: AgentData; frame: FrameControls; onCleared: () => void }) {
  const focusPane = useStore((s) => s.focusPane);
  const paneName = usePaneName(pane.projectId);
  const t = useTranscript(pane.id, { autoStart: 'new', sessionId: pane.config.sessionId });
  const changes = useChangesSummary(pane.id);
  const team = useTeam(pane.id);
  const guard = useWorkerGuard(pane.id, pane.config.role === 'worker');
  const setError = useStore((s) => s.setError);
  const releaseRule = useCallback(
    (rule: string) => {
      void daemon.call('worker.releaseRule', { paneId: pane.id, rule }).then(guard.reload, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    },
    [pane.id, guard.reload, setError],
  );
  const revertFile = useCallback((path: string) => daemon.call('git.revertFile', { paneId: pane.id, path }).then(() => undefined), [pane.id]);
  const revealItem = useStore((s) => s.revealItem);
  const openCommand = useCallback(
    (id: string, seq: number | undefined) => {
      focusPane(pane.projectId, id);
      revealItem(id, seq !== undefined ? { seq } : {});
    },
    [pane.projectId, focusPane, revealItem],
  );
  const checkedNow = useMemo(() => new Set((team.info?.done?.items ?? []).filter((i) => i.kind === 'check' && i.state === 'conferido').map((i) => i.text)), [team.info]);
  const checkCriterion = useCallback(
    (text: string, checked: boolean) => {
      void daemon.call('team.checkCriterion', { paneId: pane.id, text, checked }).then(team.reload, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    },
    [pane.id, team.reload, setError],
  );
  const ctx: ItemContext = {
    pending: t.pending,
    paneName,
    decide: t.decide,
    onPane: (id) => focusPane(pane.projectId, id),
    openCommand,
    ...(pane.config.role === 'master' && { criteria: { checked: checkedNow, check: checkCriterion } }),
    ...(pane.config.role === 'worker' && { guard: { released: guard.guard?.releasedRules ?? pane.config.releasedRules ?? [], release: releaseRule, revertFile } }),
  };
  const [tab, setTab] = useState<'chat' | 'changes'>('chat');
  const find = usePaneFind(pane.id, t.items, t.scroller);
  const showChanges = tab === 'changes' && changes.mode !== 'none' && !find.open;
  const composer = useRef<ComposerHandle>(null);
  const leanNote = emptySlashMenuText(pane.config.agent, effectiveContext(pane.config));
  const commands = useSlashCommands(pane.id, pane.config.agent);
  useRevealRequest(pane.id, t, () => setTab('chat'));
  usePromptRequest(pane.id, composer);

  return (
    <div className="agent">
      <AgentHeader
        pane={pane}
        status={t.status}
        dot={statusDot(t.status)}
        frame={frame}
        busy={t.busy}
        canRestart={t.ready}
        context={t.context}
        onInterrupt={t.interrupt}
        onRestart={t.restart}
        onCleared={onCleared}
      />
      <ContextHint paneId={pane.id} sessionId={pane.config.sessionId} context={t.context} action="Limpar conversa" />
      <WorkerGuardBanner paneId={pane.id} guard={guard.guard} onChange={guard.reload} />
      {changes.mode !== 'none' && (
        <div className="ag-tabs" role="tablist">
          <button role="tab" aria-selected={!showChanges} className={showChanges ? undefined : 'sel'} onClick={() => setTab('chat')}>
            Conversa
          </button>
          <button role="tab" aria-selected={showChanges} className={showChanges ? 'sel' : undefined} data-testid="tab-changes" onClick={() => setTab('changes')}>
            Mudanças ({changes.count})
          </button>
        </div>
      )}
      {find.open && <FindBar find={find} />}
      {showChanges && <ChangesView paneId={pane.id} version={changes.version} />}
      {/* Hidden, not unmounted: keeps the scroll position and the stick-to-bottom state. */}
      <div className="ag-list" style={showChanges ? { display: 'none' } : undefined} ref={t.scroller} onScroll={t.onScroll} onWheel={(e) => e.stopPropagation()}>
        {!t.ready && <div className="pane-placeholder">…</div>}
        {t.hasMore && <div className="ag-turn">carregando mensagens anteriores…</div>}
        {toRows(t.items).map((row) =>
          row.kind === 'tools' ? (
            <div className="ag-row" data-testid="transcript-item" key={row.key}>
              <ToolGroup tools={row.tools} paneName={paneName} />
            </div>
          ) : (
            <div className="ag-row" data-testid="transcript-item" key={row.item.key} data-item-key={row.item.key} data-seq={row.item.seq}>
              <ItemView it={row.item} ctx={ctx} />
            </div>
          ),
        )}
      </div>
      <HeldBanner paneId={pane.id} info={team.info} onChange={team.reload} />
      <Composer
        ref={composer}
        disabled={!t.canSend}
        placeholder="continuar · Enter envia · Shift+Enter quebra linha"
        disabledPlaceholder={STATUS_LABEL[t.status]}
        onSend={t.send}
        commands={leanNote ? [] : commands}
        emptyMenuText={leanNote}
      />
      <AgentFooter pane={pane} busy={t.busy} team={team} />
    </div>
  );
}

/** Consumes the store's `draftRequest` for `paneId` (a saved prompt picked in the palette). */
export function usePromptRequest(paneId: string, composer: RefObject<ComposerHandle | null>): void {
  const req = useStore((s) => (s.draftRequest?.paneId === paneId ? s.draftRequest : null));
  useEffect(() => {
    if (!req || !composer.current) return;
    useStore.getState().clearDraftRequest(req.nonce);
    composer.current.setDraft(req.text);
    composer.current.focus();
  }, [req, composer]);
}
