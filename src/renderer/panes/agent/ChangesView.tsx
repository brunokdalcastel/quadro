import { useCallback, useEffect, useMemo, useState, type UIEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ChangesResult } from '../../../shared/protocol.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

type DiffFile = ChangesResult['files'][number];

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Rows above this count render only the visible window (fixed row height). */
export const VIRTUAL_FROM = 2000;
const ROW_H = 18;
const OVERSCAN = 30;

const STATUS_TITLE: Record<DiffFile['status'], string> = { A: 'novo', M: 'modificado', D: 'apagado', R: 'renomeado' };

/**
 * Summary of an agent's changes (no hunks), refreshed when its turn ends. Drives whether the tab exists and its count.
 * `mode: 'none'` (not a repository, no git) hides the tab.
 */
export function useChangesSummary(paneId: string): { mode: ChangesResult['mode']; count: number; version: number } {
  const connected = useStore((s) => s.connection === 'connected');
  const [state, setState] = useState<{ mode: ChangesResult['mode']; count: number }>({ mode: 'none', count: 0 });
  const [version, setVersion] = useState(0);
  const load = useCallback(() => {
    daemon.call('git.changes', { paneId, summary: true }).then(
      (r) => setState({ mode: r.mode, count: r.files.length }),
      () => undefined, // keep the last known state; the tab shows its own errors
    );
  }, [paneId]);
  useEffect(() => {
    if (connected) load();
  }, [connected, load]);
  useEffect(
    () =>
      daemon.on('git.changed', ({ paneId: id }) => {
        if (id !== paneId) return;
        load();
        setVersion((v) => v + 1);
      }),
    [paneId, load],
  );
  return { ...state, version };
}

type Row = { kind: 'hunk'; text: string } | { kind: '+' | '-' | ' '; text: string };

function rowsOf(f: DiffFile): Row[] {
  const rows: Row[] = [];
  for (const h of f.hunks) {
    rows.push({ kind: 'hunk', text: h.header });
    for (const l of h.lines) rows.push(l);
  }
  return rows;
}

const rowClass = (r: Row): string => (r.kind === 'hunk' ? 'diff-hunk' : r.kind === '+' ? 'diff-add' : r.kind === '-' ? 'diff-del' : 'diff-ctx');
const rowMark = (r: Row): string => (r.kind === 'hunk' ? '' : r.kind);

function DiffBody({ file }: { file: DiffFile }) {
  const rows = useMemo(() => rowsOf(file), [file]);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    setScrollTop(e.currentTarget.scrollTop);
    setHeight(e.currentTarget.clientHeight);
  };
  useEffect(() => setScrollTop(0), [file]);

  if (file.binary) return <div className="pane-placeholder">Arquivo binário: o conteúdo não é mostrado.</div>;
  if (rows.length === 0 && file.truncated)
    return (
      <div className="pane-placeholder" data-testid="diff-cut">
        diff truncado: o conteúdo deste arquivo não coube no limite mostrado ({`+${file.added} −${file.removed}`}). Reverter continua funcionando.
      </div>
    );
  if (rows.length === 0) return <div className="pane-placeholder">{file.status === 'D' ? 'Arquivo apagado (vazio).' : 'Sem conteúdo.'}</div>;

  const virtual = rows.length > VIRTUAL_FROM;
  const first = virtual ? Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN) : 0;
  const last = virtual ? Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_H) + OVERSCAN) : rows.length;
  return (
    <div className="diff-body" data-testid="diff-body" onScroll={onScroll} onWheel={(e) => e.stopPropagation()}>
      <div className={virtual ? 'diff-virtual' : undefined} style={virtual ? { height: rows.length * ROW_H } : undefined}>
        <div style={virtual ? { transform: `translateY(${first * ROW_H}px)` } : undefined}>
          {rows.slice(first, last).map((r, i) => (
            <div key={first + i} className={`diff-line ${rowClass(r)}`}>
              <span className="diff-mark">{rowMark(r)}</span>
              {r.text === '' ? ' ' : r.text}
            </div>
          ))}
        </div>
      </div>
      {file.truncated && <div className="diff-note">diff truncado: o arquivo passa do limite mostrado</div>}
    </div>
  );
}

function ConfirmRevert({ path, onYes, onNo }: { path: string; onYes: () => void; onNo: () => void }) {
  return createPortal(
    <div className="modal-backdrop" onPointerDown={onNo}>
      <div className="modal" data-testid="revert-confirm" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Reverter arquivo</h2>
        <p>
          Desfazer as mudanças em <code>{path}</code>? Um arquivo novo é apagado. Não dá para desfazer.
        </p>
        <div className="modal-actions">
          <button onClick={onNo}>Cancelar</button>
          <button className="danger" data-testid="revert-confirm-yes" onClick={onYes}>
            Reverter
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** "Mudanças" tab of an agent pane (B2). `version` bumps when the agent's turn ends. */
export function ChangesView({ paneId, version }: { paneId: string; version: number }) {
  const [res, setRes] = useState<ChangesResult | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | undefined>();
  const [confirm, setConfirm] = useState<string | undefined>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await daemon.call('git.changes', { paneId });
      setRes(r);
      setError(undefined);
      setSelected((cur) => (cur && r.files.some((f) => f.path === cur) ? cur : r.files[0]?.path));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [paneId]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const revert = async (path: string): Promise<void> => {
    setConfirm(undefined);
    try {
      await daemon.call('git.revertFile', { paneId, path });
    } catch (e) {
      setError(errMsg(e));
    }
    await load();
  };

  const file = res?.files.find((f) => f.path === selected);
  return (
    <div className="changes" data-testid="changes-view">
      <div className="changes-bar">
        <button data-testid="changes-refresh" disabled={loading} onClick={() => void load()}>
          {loading ? 'Atualizando…' : 'Atualizar'}
        </button>
        <button data-testid="changes-revert" className="danger" disabled={!file} onClick={() => file && setConfirm(file.path)}>
          Reverter arquivo
        </button>
        <span className="changes-info">
          {res?.mode === 'worktree' && 'worktree: desde a criação do branch'}
          {res?.mode === 'turn' && (res.note ?? 'desde o início do último turno')}
        </span>
      </div>
      {res?.mode === 'turn' && (
        <div className="changes-warn" data-testid="changes-shared">
          Pasta compartilhada: mostra tudo que mudou no projeto desde o início do turno, inclusive mudanças de outros agentes.
        </div>
      )}
      {res?.truncated && <div className="changes-warn">diff truncado: há mais mudanças do que o limite mostrado</div>}
      {error && <div className="changes-warn changes-err">{error}</div>}
      {res && res.files.length === 0 && <div className="pane-placeholder">Nenhuma mudança.</div>}
      {res && res.files.length > 0 && (
        <div className="changes-split">
          <ul className="changes-files" onWheel={(e) => e.stopPropagation()}>
            {res.files.map((f) => (
              <li key={f.path}>
                <button
                  className={f.path === selected ? 'sel' : undefined}
                  data-testid="changes-file"
                  title={`${STATUS_TITLE[f.status]}: ${f.path}`}
                  onClick={() => setSelected(f.path)}
                >
                  <span className={`changes-st st-${f.status}`}>{f.status}</span>
                  <span className="changes-path">{f.path}</span>
                  {!f.binary && (
                    <span className="changes-n">
                      <span className="diff-add-n">+{f.added}</span> <span className="diff-del-n">−{f.removed}</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {file ? <DiffBody file={file} /> : <div className="pane-placeholder">Escolha um arquivo.</div>}
        </div>
      )}
      {confirm && <ConfirmRevert path={confirm} onNo={() => setConfirm(undefined)} onYes={() => void revert(confirm)} />}
    </div>
  );
}
