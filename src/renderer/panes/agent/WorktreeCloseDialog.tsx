import { useStore } from '../../state/store.js';

/** Closing an isolated agent whose worktree has uncommitted changes (B1). */
export function WorktreeCloseDialog() {
  const pending = useStore((s) => s.worktreeClose);
  const setPending = useStore((s) => s.setWorktreeClose);
  const deletePane = useStore((s) => s.deletePane);
  if (!pending) return null;
  const close = (choice: 'force' | 'keep'): void => {
    setPending(null);
    void deletePane(pending.paneId, choice);
  };
  return (
    <div className="modal-backdrop" onPointerDown={() => setPending(null)}>
      <div className="modal" data-testid="worktree-close" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Mudanças não commitadas</h2>
        <p>
          Este agente tem mudanças não commitadas em <code>{pending.path}</code> (branch <code>{pending.branch}</code>).
        </p>
        <div className="ag-actions">
          <button className="danger" data-testid="worktree-close-force" onClick={() => close('force')}>
            Remover mesmo assim
          </button>
          <button className="primary" data-testid="worktree-close-keep" onClick={() => close('keep')}>
            Manter a pasta
          </button>
          <button onClick={() => setPending(null)}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}
