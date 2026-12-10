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
export function GuardFlagItem({ rule, paths }: { rule: string; paths: string[] }) {
  return (
    <div className="ag-item ag-guard" data-testid="guard-flag">
      <span className="ag-guard-text">
        Editou caminho protegido (regra <b>{rule}</b>): <code>{paths.join(', ')}</code>
      </span>
    </div>
  );
}
