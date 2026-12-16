import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import type { Pane, ProjectEvent, ProjectEventKind } from '../../shared/types.js';
import { Icon, type IconName } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import {
  appendPage,
  eventLabel,
  eventTone,
  groupByDay,
  KIND_GROUPS,
  kindsOf,
  matchesFilter,
  prependEvent,
  timeOf,
  type KindGroup,
  type TimelineFilter,
} from './timelineModel.js';

const PAGE = 100;
/** Rows a live list keeps before the oldest are dropped (older ones come back by paging). */
const LIVE_CAP = 2000;

const ICON: Record<ProjectEventKind, IconName> = {
  'pane.created': 'plus',
  'pane.closed': 'minus',
  'turn.started': 'play',
  'turn.completed': 'check',
  'turn.interrupted': 'stop',
  'approval.requested': 'bell',
  'approval.resolved': 'check',
  error: 'close',
  quota: 'stop',
  'team.held': 'stop',
  'team.released': 'play',
  'retry.capped': 'stop',
  'retry.released': 'play',
  'rule.blocked': 'stop',
  'rule.flagged': 'stop',
  'rule.released': 'play',
  alarm: 'bell',
  'charter.updated': 'pencil',
  handoff: 'send',
  'criterion.checked': 'check',
  decision: 'bookmark',
  'task.tokens': 'history',
  'secret.blocked': 'stop',
  'secret.released': 'play',
  'team.reviewed': 'check',
  'connector.started': 'play',
  'connector.stopped': 'stop',
  'connector.failed': 'stop',
  'connector.call': 'wrench',
};

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface Props {
  projectId: string;
}

/** Left-bar tab: the project's event log, newest first, grouped by day, live (C5). */
export function Timeline({ projectId }: Props) {
  const panes = useStore((s) => s.panes[projectId]);
  const coordinatorId = useStore((s) => s.coordinatorIds[projectId]);
  const connected = useStore((s) => s.connection === 'connected');
  const focusPane = useStore((s) => s.focusPane);
  const setCoordinatorOpen = useStore((s) => s.setCoordinatorOpen);
  const [filter, setFilter] = useState<TimelineFilter>({ groups: [] });
  const [events, setEvents] = useState<ProjectEvent[]>([]);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [now, setNow] = useState(() => Date.now());
  const generation = useRef(0);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const byId = useMemo(() => new Map((panes ?? []).map((p) => [p.id, p])), [panes]);
  const teams = useMemo(
    () => (panes ?? []).filter((p): p is Extract<Pane, { kind: 'agent' }> => p.kind === 'agent' && p.config.role === 'master' && !p.hidden).sort((a, b) => a.number - b.number),
    [panes],
  );
  const paneOptions = useMemo(() => (panes ?? []).filter((p) => !p.hidden && p.kind !== 'label').sort((a, b) => a.number - b.number), [panes]);

  const params = useCallback(
    (f: TimelineFilter, before?: number) => {
      const kinds = kindsOf(f.groups);
      return {
        projectId,
        limit: PAGE,
        ...(before !== undefined && { before }),
        ...(f.paneId !== undefined && { paneId: f.paneId }),
        ...(f.teamId !== undefined && { teamId: f.teamId }),
        ...(kinds !== undefined && { kinds }),
      };
    },
    [projectId],
  );

  // First page (again) whenever the project, the filter or the connection changes.
  useEffect(() => {
    if (!connected) return;
    const gen = ++generation.current;
    setLoading(true);
    setError(undefined);
    daemon.call('events.list', params(filter)).then(
      (page) => {
        if (gen !== generation.current) return;
        setEvents(page);
        setDone(page.length < PAGE);
        setLoading(false);
      },
      (e: unknown) => {
        if (gen !== generation.current) return;
        setError(errMsg(e));
        setLoading(false);
      },
    );
  }, [connected, filter, params]);

  useEffect(
    () =>
      daemon.on('events.appended', ({ projectId: pid, event }) => {
        if (pid !== projectId || !matchesFilter(event, filterRef.current)) return;
        setEvents((l) => {
          const next = prependEvent(l, event);
          return next.length > LIVE_CAP ? next.slice(0, LIVE_CAP) : next;
        });
        setNow(Date.now());
      }),
    [projectId],
  );

  // "Hoje"/"Ontem" stay right across midnight.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const loadMore = (): void => {
    const last = events[events.length - 1];
    if (loading || done || !last) return;
    const gen = generation.current;
    setLoading(true);
    daemon.call('events.list', params(filter, last.id)).then(
      (page) => {
        if (gen !== generation.current) return;
        setEvents((l) => appendPage(l, page));
        setDone(page.length < PAGE);
        setLoading(false);
      },
      (e: unknown) => {
        if (gen !== generation.current) return;
        setError(errMsg(e));
        setLoading(false);
      },
    );
  };

  const nearEnd = (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    if (nearEnd(e.currentTarget)) loadMore();
  };
  // A page that does not fill the list, or one that arrives while the list is already at its end, fires no scroll:
  // keep loading until the list scrolls or the log ends.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loading && !done && events.length > 0 && list.current && nearEnd(list.current)) loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, done, events.length]);

  const toggleGroup = (g: KindGroup): void =>
    setFilter((f) => ({ ...f, groups: f.groups.includes(g) ? f.groups.filter((x) => x !== g) : [...f.groups, g] }));

  const open = (e: ProjectEvent): void => {
    if (!e.paneId) return;
    if (e.paneId === coordinatorId) setCoordinatorOpen(projectId, true);
    else focusPane(projectId, e.paneId);
  };

  const groups = useMemo(() => groupByDay(events, now), [events, now]);
  const filtered = filter.groups.length > 0 || filter.paneId !== undefined || filter.teamId !== undefined;

  return (
    <div className="tl" data-testid="timeline">
      <div className="tl-filters">
        <select
          className="tl-select"
          value={filter.teamId ?? ''}
          title="Filtrar por time"
          onChange={(e) => {
            const v = e.target.value;
            setFilter(({ teamId: _t, ...f }) => (v ? { ...f, teamId: v } : f));
          }}
        >
          <option value="">Todos os times</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              #{t.number} {t.title}
            </option>
          ))}
        </select>
        <select
          className="tl-select"
          value={filter.paneId ?? ''}
          title="Filtrar por painel"
          data-testid="timeline-pane-filter"
          onChange={(e) => {
            const v = e.target.value;
            setFilter(({ paneId: _p, ...f }) => (v ? { ...f, paneId: v } : f));
          }}
        >
          <option value="">Todos os painéis</option>
          {coordinatorId && <option value={coordinatorId}>Coordenador</option>}
          {paneOptions.map((p) => (
            <option key={p.id} value={p.id}>
              #{p.number} {p.title}
            </option>
          ))}
        </select>
        <div className="tl-chips">
          {(Object.keys(KIND_GROUPS) as KindGroup[]).map((g) => (
            <button key={g} className={`tl-chip${filter.groups.includes(g) ? ' on' : ''}`} aria-pressed={filter.groups.includes(g)} onClick={() => toggleGroup(g)}>
              {KIND_GROUPS[g].label}
            </button>
          ))}
          {filtered && (
            <button className="tl-chip tl-clear" title="Limpar filtros" onClick={() => setFilter({ groups: [] })}>
              Limpar
            </button>
          )}
        </div>
      </div>
      <div className="tl-list" ref={list} onScroll={onScroll}>
        {groups.map((g) => (
          <section key={g.key} className="tl-day">
            <h4 className="tl-day-label">{g.label}</h4>
            {g.events.map((e) => {
              const pane = e.paneId ? byId.get(e.paneId) : undefined;
              const isCoord = e.paneId !== undefined && e.paneId === coordinatorId;
              const closed = e.paneId !== undefined && !pane && !isCoord;
              const name = isCoord ? 'Coordenador' : e.paneNumber !== undefined ? `#${e.paneNumber} ${e.paneTitle ?? ''}` : (e.paneTitle ?? '');
              const text = eventLabel(e);
              return (
                <button
                  key={e.id}
                  className={`tl-row${closed ? ' closed' : ''}`}
                  data-testid="timeline-row"
                  data-kind={e.kind}
                  disabled={closed || !e.paneId}
                  title={closed ? `${name} — painel fechado` : `${name}: ${text}`}
                  onClick={() => open(e)}
                >
                  <span className={`tl-icon tone-${eventTone(e.kind)}`}>
                    <Icon name={ICON[e.kind]} size={12} />
                  </span>
                  <span className="tl-body">
                    <span className="tl-name">
                      {name}
                      {closed && <span className="tl-closed"> · painel fechado</span>}
                    </span>
                    <span className="tl-text">{text}</span>
                  </span>
                  <span className="tl-time">{timeOf(e.ts)}</span>
                </button>
              );
            })}
          </section>
        ))}
        {events.length === 0 && !loading && !error && <div className="ex-empty">{filtered ? 'Nenhum evento com esses filtros.' : 'Nada aconteceu neste projeto ainda.'}</div>}
        {loading && <div className="tl-more">Carregando…</div>}
        {error && <div className="tl-more tl-error">{error}</div>}
        {!loading && !done && events.length > 0 && (
          <button className="tl-more" onClick={loadMore}>
            Carregar mais
          </button>
        )}
      </div>
    </div>
  );
}
