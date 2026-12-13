import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamInfo } from '../../../shared/protocol.js';
import type { AgentId, Pane } from '../../../shared/types.js';
import type { UsageWindow } from '../../../shared/usage.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Windows offered before the CLI reported any usage. */
const DEFAULT_WINDOWS: Partial<Record<AgentId, { id: string; label: string }[]>> = {
  claude: [
    { id: 'five_hour', label: '5 h' },
    { id: 'seven_day', label: '7 dias' },
  ],
  codex: [
    { id: 'primary', label: 'principal' },
    { id: 'secondary', label: 'secundária' },
  ],
};
const PERCENTS = Array.from({ length: 11 }, (_, i) => 50 + i * 5);
export const ACCOUNT_NOTE = 'A cota é da conta: outros times do mesmo CLI consomem a mesma janela.';

/** Local HH:MM of a unix-seconds time. */
export const clockOf = (s: number): string => new Date(s * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/** Quota limit state of a pane's team, refreshed on `team.hold` and on reconnect. */
export function useTeam(paneId: string): { info: TeamInfo | undefined; reload: () => void } {
  const connected = useStore((s) => s.connection === 'connected');
  const [info, setInfo] = useState<TeamInfo | undefined>();
  const teamId = useRef<string | null>(null);
  const reload = useCallback(() => {
    daemon.call('team.get', { paneId }).then(
      (r) => {
        teamId.current = r.teamId;
        setInfo(r);
      },
      () => undefined,
    );
  }, [paneId]);
  useEffect(() => {
    if (connected) reload();
  }, [connected, reload]);
  useEffect(
    () =>
      daemon.on('team.hold', ({ teamId: id }) => {
        if (id === teamId.current || id === paneId) reload();
      }),
    [paneId, reload],
  );
  useEffect(
    () =>
      daemon.on('team.charter', ({ teamId: id }) => {
        if (id === teamId.current || id === paneId) reload();
      }),
    [paneId, reload],
  );
  useEffect(
    () =>
      daemon.on('team.done', ({ teamId: id }) => {
        if (id === teamId.current || id === paneId) reload();
      }),
    [paneId, reload],
  );
  useEffect(
    () =>
      daemon.on('team.tokens', ({ teamId: id }) => {
        if (id === teamId.current || id === paneId) reload();
      }),
    [paneId, reload],
  );
  useEffect(
    () =>
      daemon.on('team.review', ({ teamId: id }) => {
        if (id === teamId.current || id === paneId) reload();
      }),
    [paneId, reload],
  );
  return { info, reload };
}

function windowsFor(agent: AgentId, usage: UsageWindow[] | undefined): { id: string; label: string; used?: number }[] {
  const known = (usage ?? []).map((w) => ({ id: w.id, label: w.label, used: w.used }));
  return known.length > 0 ? known : (DEFAULT_WINDOWS[agent] ?? []);
}

/** Footer control of a team lead or the coordinator: quota window + % that pauses the team's new turns (B3). */
export function TeamLimitControl({ pane, info, onChange }: { pane: AgentData; info: TeamInfo | undefined; onChange: (i: TeamInfo) => void }) {
  const setError = useStore((s) => s.setError);
  const usage = useStore((s) => s.usage[pane.config.agent]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const agent = pane.config.agent;
  const available = info?.available ?? agent !== 'antigravity';
  const windows = windowsFor(agent, usage?.kind === 'quota' ? usage.windows : undefined);
  const limit = info?.limit && info.limit.agent === agent ? info.limit : null;
  const label = limit ? `${windows.find((w) => w.id === limit.windowId)?.label ?? limit.windowId} ≥ ${Math.round(limit.threshold * 100)}%` : 'sem limite';

  const save = (next: { windowId: string; threshold: number } | null): void => {
    void daemon
      .call('team.setLimit', { paneId: pane.id, limit: next && { agent, ...next } })
      .then(onChange)
      .catch((e: unknown) => setError(errMsg(e)));
  };

  if (!available) {
    return (
      <span className="team-limit-btn disabled" title={info?.reason ?? 'Limite indisponível para Antigravity'} data-testid="team-limit-unavailable">
        limite indisponível
      </span>
    );
  }
  const current = limit ?? { windowId: windows[0]?.id ?? '', threshold: 0.8 };
  return (
    <div className="team-limit" ref={box}>
      <button className={`team-limit-btn${limit ? ' on' : ''}`} data-testid="team-limit" title={`Limite de cota do time. ${ACCOUNT_NOTE}`} onClick={() => setOpen((o) => !o)}>
        ⏸ {label}
      </button>
      {open && (
        <div className="team-limit-pop" data-testid="team-limit-pop" onWheel={(e) => e.stopPropagation()}>
          <div className="team-limit-title">Pausar o time quando a cota passar de</div>
          <div className="team-limit-row">
            <select
              value={current.windowId}
              data-testid="team-limit-window"
              onChange={(e) => save({ windowId: e.target.value, threshold: current.threshold })}
            >
              {windows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.label}
                  {w.used !== undefined ? ` (agora ${Math.round(w.used * 100)}%)` : ''}
                </option>
              ))}
            </select>
            <select
              value={limit ? String(Math.round(limit.threshold * 100)) : ''}
              data-testid="team-limit-percent"
              onChange={(e) => (e.target.value === '' ? save(null) : save({ windowId: current.windowId, threshold: Number(e.target.value) / 100 }))}
            >
              <option value="">sem limite</option>
              {PERCENTS.map((p) => (
                <option key={p} value={p}>
                  {p}%
                </option>
              ))}
            </select>
          </div>
          <p className="team-limit-note">{ACCOUNT_NOTE} O turno em andamento nunca é cortado; os novos ficam retidos até a janela renovar ou você liberar.</p>
        </div>
      )}
    </div>
  );
}

/** Band shown in every pane of a held team, with "Liberar", plus the messages held for this pane. */
export function HeldBanner({ paneId, info, onChange }: { paneId: string; info: TeamInfo | undefined; onChange: (i: TeamInfo) => void }) {
  const setError = useStore((s) => s.setError);
  const [busy, setBusy] = useState(false);
  if (!info) return null;
  const hold = info.hold?.held ? info.hold : undefined;
  if (!hold && info.queued.length === 0) return null;
  const budget = hold?.reason === 'budget';
  const release = (): void => {
    setBusy(true);
    void daemon
      .call(budget ? 'team.releaseBudget' : 'team.release', { paneId })
      .then(onChange)
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="held" data-testid="held-banner">
      {hold && (
        <div className="held-band">
          <span>
            {budget ? 'Time pausado pelo orçamento da tarefa' : 'Time pausado pelo limite'}
            {hold.label ? ` (${hold.label})` : ''}
            {hold.resetsAt !== undefined ? ` · libera às ${clockOf(hold.resetsAt)}` : ''}
          </span>
          <button className="primary" disabled={busy} data-testid="held-release" onClick={release}>
            {budget ? 'Liberar +50%' : 'Liberar'}
          </button>
        </div>
      )}
      {info.queued.map((m) => (
        <div key={`${m.ts}-${m.text.slice(0, 20)}`} className="held-msg" data-testid="held-msg">
          <span className="held-badge">{budget ? 'retido pelo orçamento' : 'retido por limite'}</span>
          <span className="held-text">{m.text}</span>
        </div>
      ))}
    </div>
  );
}
