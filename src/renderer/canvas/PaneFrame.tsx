import { memo, useCallback, useState } from 'react';
import { AGENT_NAME, AgentIcon } from '../components/AgentIcon.js';
import type { Pane, Rect, Viewport } from '../../shared/types.js';
import { AgentPane } from '../panes/agent/AgentPane.js';
import { LabelPane } from '../panes/LabelPane.js';
import { NotePane } from '../panes/NotePane.js';
import { TerminalPane } from '../panes/TerminalPane.js';
import { useStore } from '../state/store.js';
import { useDragResize, type Edge } from './useDragResize.js';

const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

interface Props {
  pane: Pane;
  zoom: Viewport['zoom'];
  visible: boolean;
  focused: boolean;
  selected: boolean;
  z: number;
  maximized?: boolean;
  /** Visual-only rect while maximized (the stored rect is untouched). */
  rectOverride?: Rect | undefined;
}

/** What an agent pane needs to draw its own header (drag, close, maximize). */
export interface FrameControls {
  dragStart(e: React.PointerEvent<HTMLElement>): void;
  dragMove(e: React.PointerEvent<HTMLElement>): void;
  dragEnd(e: React.PointerEvent<HTMLElement>): void;
  toggleSelect(): void;
  close(): void;
  maximized: boolean;
  toggleMaximize(): void;
}

function kindLabel(p: Pane): string {
  if (p.kind === 'terminal') return p.config.shell;
  if (p.kind === 'agent') return p.config.agent;
  return p.kind === 'note' ? 'nota' : 'label';
}

function PaneFrameImpl({ pane, zoom, visible, focused, selected, z, maximized = false, rectOverride }: Props) {
  const setMaximizedPaneId = useStore((s) => s.setMaximizedPaneId);
  const patchRect = useStore((s) => s.patchRect);
  const focus = useStore((s) => s.focus);
  const toggleSelect = useStore((s) => s.toggleSelect);
  const deletePane = useStore((s) => s.deletePane);
  const renamePane = useStore((s) => s.renamePane);
  const exitCode = useStore((s) => s.termExit[pane.id]);
  const [editing, setEditing] = useState(false);

  const onChange = useCallback((r: Rect) => patchRect(pane.id, r), [patchRect, pane.id]);
  const drag = useDragResize(pane.rect, zoom, onChange);

  const isLabel = pane.kind === 'label';
  const state = pane.kind === 'terminal' ? (exitCode === undefined ? 'ativo' : `encerrado (${exitCode})`) : '';
  // Agent panes draw their own header; the generic one stays while off-screen (placeholder).
  const ownHeader = pane.kind === 'agent' && visible;
  const r = rectOverride ?? pane.rect;
  const controls: FrameControls = {
    dragStart: (e) => (maximized ? undefined : drag.begin('move')(e)),
    dragMove: drag.move,
    dragEnd: drag.end,
    toggleSelect: () => toggleSelect(pane.id),
    close: () => void deletePane(pane.id),
    maximized,
    toggleMaximize: () => setMaximizedPaneId(maximized ? null : pane.id),
  };

  return (
    <div
      data-number={pane.number}
      className={`pane pane-${pane.kind}${focused ? ' focused' : ''}${selected ? ' selected' : ''}${maximized ? ' maximized' : ''}`}
      style={{ left: r.x, top: r.y, width: r.w, height: r.h, zIndex: maximized ? 5000 : focused ? z + 1000 : z }}
      onPointerDown={(e) => {
        e.stopPropagation();
        focus(pane.id);
      }}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {!isLabel && !ownHeader && (
        <div
          className="pane-title"
          onPointerDown={(e) => {
            if (e.shiftKey) {
              e.stopPropagation();
              toggleSelect(pane.id);
              return;
            }
            drag.begin('move')(e);
          }}
          onPointerMove={drag.move}
          onPointerUp={drag.end}
        >
          {pane.kind === 'agent' ? (
            <span className="pane-badge" title={`#${pane.number} · ${AGENT_NAME[pane.config.agent]}`}>
              <AgentIcon agent={pane.config.agent} size={22} />
              <span className="pane-number">{pane.number}</span>
            </span>
          ) : (
            <span className="pane-number">{pane.number}</span>
          )}
          {editing ? (
            <input
              className="pane-title-input"
              autoFocus
              defaultValue={pane.title}
              onPointerDown={(e) => e.stopPropagation()}
              onBlur={(e) => {
                setEditing(false);
                renamePane(pane.id, e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setEditing(false);
              }}
            />
          ) : (
            <span className="pane-title-text" onDoubleClick={() => setEditing(true)}>
              {pane.title}
            </span>
          )}
          <span className="pane-kind">{kindLabel(pane)}</span>
          {state && <span className="pane-state">{state}</span>}
          <button className="pane-close" title="Fechar" onPointerDown={(e) => e.stopPropagation()} onClick={() => void deletePane(pane.id)}>
            ×
          </button>
        </div>
      )}
      {isLabel && <div className="label-handle" onPointerDown={drag.begin('move')} onPointerMove={drag.move} onPointerUp={drag.end} title="Arrastar" />}
      <div className="pane-body">
        {!visible ? (
          <div className="pane-placeholder">
            {pane.title} {state && `· ${state}`}
          </div>
        ) : pane.kind === 'terminal' ? (
          <TerminalPane pane={pane} />
        ) : pane.kind === 'note' ? (
          <NotePane pane={pane} />
        ) : pane.kind === 'label' ? (
          <LabelPane pane={pane} />
        ) : (
          <AgentPane pane={pane} frame={controls} />
        )}
      </div>
      {!maximized && EDGES.map((edge) => (
        <div key={edge} className={`resize resize-${edge}`} onPointerDown={drag.begin(edge)} onPointerMove={drag.move} onPointerUp={drag.end} />
      ))}
    </div>
  );
}

export const PaneFrame = memo(PaneFrameImpl);
