import { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchHit } from '../../shared/types.js';
import { Icon } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { groupHits, queryTerms, relativeTime, splitByRanges } from './searchModel.js';

const DEBOUNCE_MS = 150;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface Result {
  q: string;
  hits: SearchHit[];
  indexing: boolean;
  progress?: { done: number; total: number };
}

/** Opens a hit: the pane (and its item), the note, or the coordinator bar (its conversation or its history). */
function openHit(projectId: string, hit: SearchHit, q: string): void {
  const s = useStore.getState();
  const terms = queryTerms(q);
  if (hit.source === 'archive') {
    s.openCoordinatorHistory(projectId);
    return;
  }
  const pane = (s.panes[projectId] ?? []).find((p) => p.id === hit.paneId);
  if (pane?.hidden || s.coordinatorIds[projectId] === hit.paneId) {
    s.setCoordinatorOpen(projectId, true);
    s.revealItem(hit.paneId, { ...(hit.seq !== undefined && { seq: hit.seq }), terms });
    return;
  }
  s.focusPane(projectId, hit.paneId);
  if (hit.source === 'transcript') s.revealItem(hit.paneId, { ...(hit.seq !== undefined && { seq: hit.seq }), terms });
}

/** Ctrl+Shift+F: full-text search over the project's conversations and notes. */
export function GlobalSearch({ projectId }: { projectId: string }) {
  const setOpen = useStore((s) => s.setSearchOpen);
  const [q, setQ] = useState('');
  const [result, setResult] = useState<Result | undefined>();
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const seq = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mine = ++seq.current;
    if (q.trim() === '') {
      setResult(undefined);
      setBusy(false);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      void daemon
        .call('search.query', { projectId, q, limit: 100 })
        .then((r) => {
          if (mine !== seq.current) return;
          setResult({ q, hits: r.hits, indexing: r.indexing, ...(r.progress && { progress: r.progress }) });
          setSel(0);
        })
        .catch((e: unknown) => {
          if (mine === seq.current) useStore.getState().setError(errMsg(e));
        })
        .finally(() => {
          if (mine === seq.current) setBusy(false);
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, projectId]);

  const groups = useMemo(() => groupHits(result?.hits ?? []), [result]);
  const flat = useMemo(() => groups.flatMap((g) => g.hits), [groups]);
  const current = Math.min(sel, Math.max(0, flat.length - 1));

  useEffect(() => {
    list.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const open = (hit: SearchHit | undefined): void => {
    if (!hit) return;
    setOpen(false);
    openHit(projectId, hit, result?.q ?? q);
  };

  let index = 0;
  return (
    <div className="modal-backdrop palette-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="palette gsearch" data-testid="global-search" onPointerDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="search" size={14} />
          <input
            autoFocus
            data-testid="global-search-input"
            value={q}
            placeholder="Buscar nas conversas e notas do projeto…"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((current + 1) % Math.max(1, flat.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((current - 1 + flat.length) % Math.max(1, flat.length));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                open(flat[current]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }
            }}
          />
          {busy && <span className="gsearch-busy">buscando…</span>}
        </div>
        {result?.indexing && (
          <div className="gsearch-indexing" data-testid="global-search-indexing">
            indexando histórico…{result.progress && result.progress.total > 0 ? ` ${Math.floor((100 * result.progress.done) / result.progress.total)}%` : ''}{' '}
            (resultados antigos podem faltar)
          </div>
        )}
        <div className="palette-list" ref={list}>
          {result && flat.length === 0 && !busy && <div className="palette-empty">Nada encontrado.</div>}
          {!result && <div className="palette-empty">Digite para buscar. Termos com 3 letras ou mais acham o começo das palavras.</div>}
          {groups.map((g) => (
            <div key={g.key} className="gsearch-group">
              <div className="gsearch-pane">
                {g.paneNumber > 0 ? `#${g.paneNumber} ` : ''}
                {g.paneTitle}
                {g.archived && <span className="gsearch-tag">conversa anterior</span>}
              </div>
              {g.hits.map((h) => {
                const i = index++;
                return (
                  <div
                    key={`${h.source}:${h.seq ?? ''}:${h.ts}:${i}`}
                    data-index={i}
                    data-testid="global-search-hit"
                    data-seq={h.seq}
                    className={`gsearch-hit${i === current ? ' sel' : ''}`}
                    onPointerMove={() => i !== current && setSel(i)}
                    onClick={() => open(h)}
                  >
                    <span className="gsearch-snippet">
                      {splitByRanges(h.snippet, h.ranges).map((p, k) => (p.mark ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
                    </span>
                    <span className="gsearch-when" title={new Date(h.ts).toLocaleString('pt-BR')}>
                      {relativeTime(h.ts)}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
