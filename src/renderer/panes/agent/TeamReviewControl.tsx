import { useEffect, useRef, useState } from 'react';
import type { TeamInfo } from '../../../shared/protocol.js';
import type { Pane } from '../../../shared/types.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Footer of a team lead (0.10, G8): "Revisar o time" once the periodic review is due, with "Marcar como revisado". */
export function TeamReviewControl({ pane, info, onChange }: { pane: AgentData; info: TeamInfo | undefined; onChange: (i: TeamInfo) => void }) {
  const setError = useStore((s) => s.setError);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [open]);
  const review = info?.review;
  if (!review?.due) return null;
  const mark = (): void => {
    setBusy(true);
    const n = note.trim();
    void daemon
      .call('team.markReviewed', { paneId: pane.id, ...(n !== '' && { note: n }) })
      .then((i) => {
        setOpen(false);
        setNote('');
        onChange(i);
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="team-limit" ref={box}>
      <button className="team-limit-btn review-chip" data-testid="team-review" title="Revisão periódica do time" onClick={() => setOpen((o) => !o)}>
        Revisar o time
      </button>
      {open && (
        <div className="team-limit-pop review-pop" data-testid="team-review-pop" onWheel={(e) => e.stopPropagation()}>
          <div className="team-limit-title">Revisão do time ({review.tasks} tarefas)</div>
          {review.summary && <p className="review-summary">{review.summary}</p>}
          {review.suggestions && review.suggestions.length > 0 ? (
            <ul className="review-tips">
              {review.suggestions.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          ) : (
            <p className="review-summary">Nenhuma sugestão: o time está indo bem.</p>
          )}
          <textarea rows={2} placeholder="Nota opcional (vira uma decisão na memória do projeto)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Nota da revisão" />
          <button className="primary" disabled={busy} onClick={mark} data-testid="team-review-mark">
            Marcar como revisado
          </button>
        </div>
      )}
    </div>
  );
}
