import { useState } from 'react';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Name of a team template: "Salvar como modelo…" from a team lead, or renaming one from the explorer (C4). */
export function TemplateNameDialog() {
  const dialog = useStore((s) => s.templateDialog);
  const setDialog = useStore((s) => s.setTemplateDialog);
  const pushNotice = useStore((s) => s.pushNotice);
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  if (!dialog) return null;

  const close = (): void => {
    setError(undefined);
    setDialog(null);
  };
  const submit = (name: string): void => {
    setSaving(true);
    setError(undefined);
    const call =
      dialog.mode === 'save'
        ? daemon.call('team.saveTemplate', { leadPaneId: dialog.leadPaneId, name }).then((t) => pushNotice(`Modelo "${t.name}" salvo.`))
        : daemon.call('team.renameTemplate', { id: dialog.templateId, name }).then(() => undefined);
    void call
      .then(close)
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <form
        className="modal"
        data-testid="template-dialog"
        onPointerDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
          if (name !== '') submit(name);
        }}
        onKeyDown={(e) => e.key === 'Escape' && close()}
      >
        <h2>{dialog.mode === 'save' ? 'Salvar time como modelo' : 'Renomear modelo'}</h2>
        {dialog.mode === 'save' && (
          <p>Guarda o líder e os workers com CLI, modelo, título e instruções iniciais. As conversas não vão junto.</p>
        )}
        <input name="name" className="tpl-name" autoFocus maxLength={100} defaultValue={dialog.name} placeholder="Nome do modelo" />
        {error && <p className="tpl-error">{error}</p>}
        <div className="ag-actions">
          <button type="submit" className="primary" disabled={saving}>
            {dialog.mode === 'save' ? 'Salvar' : 'Renomear'}
          </button>
          <button type="button" onClick={close}>
            Cancelar
          </button>
        </div>
      </form>
    </div>
  );
}
