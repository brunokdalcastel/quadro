import { useEffect, useState } from 'react';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

type Status = 'done' | 'partial' | 'blocked';
const LABEL: Record<Status, string> = { done: 'handoff: pronto', partial: 'handoff: parcial', blocked: 'handoff: bloqueado' };
const TONE: Record<Status, string> = { done: 'ok', partial: 'warn', blocked: 'err' };

/** Worker header chip with the status of its last handoff (0.10, G3). */
export function HandoffChip({ paneId }: { paneId: string }) {
  const connected = useStore((s) => s.connection === 'connected');
  const [h, setH] = useState<{ status: Status | null; missing: boolean }>({ status: null, missing: false });
  useEffect(() => {
    if (!connected) return;
    void daemon
      .call('worker.getHandoff', { paneId })
      .then(setH)
      .catch(() => undefined);
  }, [connected, paneId]);
  useEffect(
    () =>
      daemon.on('worker.handoff', (d) => {
        if (d.paneId === paneId) setH({ status: d.status, missing: d.missing });
      }),
    [paneId],
  );
  if (h.status) {
    return (
      <span className={`ag-chip ag-chip-handoff ${TONE[h.status]}`} data-testid="handoff-chip" title="Status que o worker declarou no fim do último turno">
        {LABEL[h.status]}
      </span>
    );
  }
  if (!h.missing) return null;
  return (
    <span className="ag-chip ag-chip-handoff warn" data-testid="handoff-chip" title="O worker terminou o turno sem o bloco de handoff; o líder deve pedir">
      sem handoff
    </span>
  );
}
