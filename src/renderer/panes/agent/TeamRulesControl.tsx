import { useEffect, useRef, useState } from 'react';
import type { TeamInfo } from '../../../shared/protocol.js';
import type { Pane } from '../../../shared/types.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;
const CAPS = Array.from({ length: 10 }, (_, i) => i + 1);
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Footer control of a team lead: the correction cap of its workers, over the project's (0.8). */
export function TeamRulesControl({ pane, info, onChange }: { pane: AgentData; info: TeamInfo | undefined; onChange: (i: TeamInfo) => void }) {
  const setError = useStore((s) => s.setError);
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
  if (!info) return null;
  const cap = info.retryCap;
  const own = cap.source === 'time';
  const save = (retryCap: number | null): void => {
    void daemon
      .call('team.setRules', { paneId: pane.id, rules: retryCap === null ? null : { retryCap } })
      .then(onChange)
      .catch((e: unknown) => setError(errMsg(e)));
  };
  return (
    <div className="team-limit" ref={box}>
      <button className={`team-limit-btn${own ? ' on' : ''}`} data-testid="team-cap" title={`Teto de correções por worker (${cap.source})`} onClick={() => setOpen((o) => !o)}>
        Teto: {cap.value} {cap.value === 1 ? 'correção' : 'correções'}
      </button>
      {open && (
        <div className="team-limit-pop" data-testid="team-cap-pop" onWheel={(e) => e.stopPropagation()}>
          <div className="team-limit-title">Correções por worker neste time</div>
          <div className="team-limit-row">
            <select value={own ? String(cap.value) : ''} data-testid="team-cap-select" onChange={(e) => save(e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">usar o do projeto{own ? '' : ` (${cap.value})`}</option>
              {CAPS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <p className="team-limit-note">Cada instrução enviada a um worker conta uma correção. No teto, o líder para e você decide se libera mais.</p>
        </div>
      )}
    </div>
  );
}
