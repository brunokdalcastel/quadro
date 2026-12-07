import { Icon } from '../components/Icon.js';
import type { Viewport } from '../../shared/types.js';
import { clampZoom, zoomAt, type Size } from './viewport.js';

interface Props {
  vp: Viewport;
  screen: Size;
  agents: number;
  working: number;
  onAgents(): void;
  onArrange(): void;
  onFit(): void;
  onViewport(vp: Viewport): void;
}

const ZOOM_STEP = 0.1;

/** Zooms around the screen center to an absolute zoom level. */
function zoomTo(vp: Viewport, screen: Size, zoom: number): Viewport {
  const target = clampZoom(Math.round(zoom * 100) / 100);
  return zoomAt(vp, { x: screen.w / 2, y: screen.h / 2 }, Math.log(target / vp.zoom));
}

/** Bottom-right canvas bar: agent count, reorganize, fit and zoom controls. */
export function StatusBar({ vp, screen, agents, working, onAgents, onArrange, onFit, onViewport }: Props) {
  const pct = Math.round(vp.zoom * 100);
  return (
    <div className="canvas-status" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <button className="cs-btn" title="Mostrar o explorador de times" onClick={onAgents}>
        {working > 0 ? `${working} de ${agents} trabalhando` : `${agents} ${agents === 1 ? 'agente' : 'agentes'}`}
      </button>
      <button className="cs-btn" title="Organizar os painéis por time" onClick={onArrange}>
        Reorganizar
      </button>
      <button className="cs-btn" title="Enquadrar todos os painéis" onClick={onFit}>
        Ajustar
      </button>
      <span className="cs-sep" />
      <button className="cs-btn cs-icon" title="Diminuir zoom" onClick={() => onViewport(zoomTo(vp, screen, vp.zoom - ZOOM_STEP))}>
        <Icon name="minus" size={14} />
      </button>
      <button className="cs-btn cs-zoom" title="Voltar a 100%" onClick={() => onViewport(zoomTo(vp, screen, 1))}>
        {pct}%
      </button>
      <button className="cs-btn cs-icon" title="Aumentar zoom" onClick={() => onViewport(zoomTo(vp, screen, vp.zoom + ZOOM_STEP))}>
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}
