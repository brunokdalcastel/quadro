import { useState } from 'react';
import type { Pane } from '../../shared/types.js';
import { useStore } from '../state/store.js';

type LabelData = Extract<Pane, { kind: 'label' }>;

/** Large free-standing text; the title is the text. */
export function LabelPane({ pane }: { pane: LabelData }) {
  const renamePane = useStore((s) => s.renamePane);
  const [editing, setEditing] = useState(false);
  return editing ? (
    <input
      className="label-input"
      autoFocus
      defaultValue={pane.title}
      onBlur={(e) => {
        setEditing(false);
        renamePane(pane.id, e.currentTarget.value);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  ) : (
    <div className="label-text" onDoubleClick={() => setEditing(true)} title="Duplo clique para editar">
      {pane.title}
    </div>
  );
}
