import { useRef, useState } from 'react';
import type { Group as GroupT } from '../../shared/types.js';
import { useStore } from '../state/store.js';

/** Titled rectangle behind its panes. Dragging the title moves the group and its panes. */
export function Group({ group, zoom }: { group: GroupT; zoom: number }) {
  const moveGroup = useStore((s) => s.moveGroup);
  const renameGroup = useStore((s) => s.renameGroup);
  const deleteGroup = useStore((s) => s.deleteGroup);
  const last = useRef<{ x: number; y: number } | undefined>(undefined);
  const [editing, setEditing] = useState(false);

  return (
    <div className="group" style={{ left: group.rect.x, top: group.rect.y, width: group.rect.w, height: group.rect.h }}>
      <div
        className="group-title"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          last.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const l = last.current;
          if (!l) return;
          moveGroup(group.id, (e.clientX - l.x) / zoom, (e.clientY - l.y) / zoom);
          last.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          last.current = undefined;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }}
      >
        {editing ? (
          <input
            autoFocus
            defaultValue={group.title}
            onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              setEditing(false);
              renameGroup(group.id, e.currentTarget.value);
            }}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        ) : (
          <span onDoubleClick={() => setEditing(true)}>{group.title}</span>
        )}
        <button title="Desfazer grupo" onPointerDown={(e) => e.stopPropagation()} onClick={() => void deleteGroup(group.id)}>
          ×
        </button>
      </div>
    </div>
  );
}
