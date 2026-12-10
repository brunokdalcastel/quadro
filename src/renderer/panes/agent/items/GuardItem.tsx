import { useState } from 'react';

/** An edit the protected-path rules stopped before it happened, with the button that lets this worker through. */
export function GuardItem({ rule, path, released, onRelease }: { rule: string; path: string; released: boolean; onRelease?: () => void }) {
  return (
    <div className="ag-item ag-guard" data-testid="guard-block">
      <span className="ag-guard-text">
        Bloqueado pela regra <b>{rule}</b>: <code>{path}</code>
      </span>
      {released ? (
        <span className="ag-guard-done">Liberada</span>
      ) : (
        onRelease && (
          <button data-testid="guard-release-rule" onClick={onRelease}>
            Liberar
          </button>
        )
      )}
    </div>
  );
}

/** Edits to protected paths found in the turn's diff (the check that runs at the end of the turn). */
export function GuardFlagItem({ rule, paths, onRevert }: { rule: string; paths: string[]; onRevert?: (path: string) => Promise<void> }) {
  const [done, setDone] = useState<Record<string, 'reverted'>>({});
  const [busy, setBusy] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [kept, setKept] = useState(false);

  const revert = async (path: string): Promise<void> => {
    if (!onRevert) return;
    setBusy(path);
    setError(undefined);
    try {
      await onRevert(path);
      setDone((d) => ({ ...d, [path]: 'reverted' }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
    }
  };

  if (kept) {
    return (
      <div className="ag-item ag-guard" data-testid="guard-flag">
        <span className="ag-guard-text">
          Mantido: edição em caminho protegido (regra <b>{rule}</b>), {paths.length} {paths.length === 1 ? 'arquivo' : 'arquivos'}
        </span>
      </div>
    );
  }
  const open = paths.filter((p) => done[p] === undefined);
  return (
    <div className="ag-item ag-guard" data-testid="guard-flag">
      <span className="ag-guard-text">
        Editado apesar da regra <b>{rule}</b>:
      </span>
      <ul className="ag-guard-files">
        {paths.map((p) => (
          <li key={p}>
            <code>{p}</code>
            {done[p] === 'reverted' ? (
              <span className="ag-guard-done">Revertido</span>
            ) : (
              onRevert && (
                <button data-testid="guard-flag-revert" disabled={busy !== undefined} onClick={() => void revert(p)}>
                  Reverter
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      {error && <span className="ag-guard-error">{error}</span>}
      {open.length > 0 && (
        <button data-testid="guard-flag-keep" onClick={() => setKept(true)}>
          Manter
        </button>
      )}
    </div>
  );
}
