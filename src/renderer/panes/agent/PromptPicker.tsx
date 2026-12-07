import { useEffect, useState } from 'react';
import type { SavedPrompt } from '../../../shared/prompts.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';
import { Icon } from '../../components/Icon.js';

/** Button next to the composer: inserts a saved prompt into the message box. */
export function PromptPicker({ disabled, onPick }: { disabled: boolean; onPick: (body: string) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SavedPrompt[]>([]);
  const setPromptsOpen = useStore((s) => s.setPromptsOpen);

  useEffect(() => {
    if (!open) return;
    void daemon
      .call('prompts.list', {})
      .then(setList)
      .catch(() => setList([]));
  }, [open]);

  return (
    <div className="ag-prompts">
      <button className="ag-icon-btn" title="Inserir um prompt salvo" disabled={disabled} onClick={() => setOpen((v) => !v)}>
        <Icon name="prompts" />
      </button>
      {open && (
        <div className="ag-prompts-menu" onPointerDown={(e) => e.stopPropagation()}>
          {list.length === 0 && <div className="muted">Nenhum prompt salvo.</div>}
          {list.map((p) => (
            <button
              key={p.id}
              title={p.body.slice(0, 300)}
              onClick={() => {
                onPick(p.body);
                setOpen(false);
              }}
            >
              {p.title}
            </button>
          ))}
          <button
            className="ag-prompts-manage"
            onClick={() => {
              setOpen(false);
              setPromptsOpen(true);
            }}
          >
            Gerenciar prompts…
          </button>
        </div>
      )}
    </div>
  );
}
