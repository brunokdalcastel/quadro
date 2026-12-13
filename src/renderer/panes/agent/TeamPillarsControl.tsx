import { useEffect, useRef, useState } from 'react';
import type { TeamInfo } from '../../../shared/protocol.js';
import type { Pane } from '../../../shared/types.js';
import { useStore } from '../../state/store.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;
const MARK = { ok: '✓', 'atenção': '!', falta: '·' } as const;

/** Footer of a team lead (0.10, G2): "Ficha do time" and the chip "Pilares N de 8" with what is missing. */
export function TeamPillarsControl({ pane, info, onOpen }: { pane: AgentData; info: TeamInfo | undefined; onOpen: () => void }) {
  const setTeamWizard = useStore((s) => s.setTeamWizard);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const pillars = info?.pillars;
  if (!pillars) return null;
  const ok = pillars.filter((p) => p.state === 'ok').length;
  const gap = pillars.find((p) => p.state === 'falta') ?? pillars.find((p) => p.state !== 'ok');
  const wizard = (step?: number): void => {
    setOpen(false);
    setTeamWizard({ mode: 'edit', projectId: pane.projectId, paneId: pane.id, ...(step !== undefined && { step }) });
  };
  return (
    <>
      <button className="team-limit-btn" data-testid="team-charter" title="Meta, critério de pronto, papéis e limites do time" onClick={() => wizard()}>
        Ficha do time
      </button>
      <div className="team-limit" ref={box}>
        <button
          className={`team-limit-btn pillars-chip${ok === 8 ? ' full' : ''}`}
          data-testid="team-pillars"
          title="Os 8 pilares de um time de agentes"
          onClick={() => {
            if (!open) onOpen();
            setOpen((o) => !o);
          }}
        >
          Pilares {ok} de 8
        </button>
        {open && (
          <div className="team-limit-pop pillars-pop" data-testid="team-pillars-pop" onWheel={(e) => e.stopPropagation()}>
            <div className="team-limit-title">Pilares do time</div>
            {pillars.map((p) => (
              <button key={p.id} className={`pillar-row ${p.state === 'ok' ? 'ok' : p.state === 'falta' ? 'missing' : 'warn'}`} title="Abrir no configurador" onClick={() => wizard(p.step)}>
                <span className="pillar-mark">{MARK[p.state]}</span>
                <span className="pillar-text">
                  <strong>
                    {p.id}. {p.name}
                  </strong>
                  <span>{p.reason}</span>
                </span>
              </button>
            ))}
            {gap && (
              <button className="primary" onClick={() => wizard(gap.step)}>
                Completar o que falta
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
