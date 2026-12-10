import { useCallback, useEffect, useState } from 'react';
import type { WorkerGuard } from '../../../shared/protocol.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Guard state of a worker (correction cap), refreshed on `worker.guard` and on reconnect. */
export function useWorkerGuard(paneId: string, enabled: boolean): { guard: WorkerGuard | undefined; reload: () => void } {
  const connected = useStore((s) => s.connection === 'connected');
  const [guard, setGuard] = useState<WorkerGuard | undefined>();
  const reload = useCallback(() => {
    if (!enabled) return;
    daemon.call('worker.guard', { paneId }).then(setGuard, () => undefined);
  }, [paneId, enabled]);
  useEffect(() => {
    if (connected) reload();
  }, [connected, reload]);
  useEffect(
    () =>
      daemon.on('worker.guard', ({ paneId: id }) => {
        if (id === paneId) reload();
      }),
    [paneId, reload],
  );
  return { guard, reload };
}

/** Band on top of a worker that hit its correction cap, with the button that lets the lead go on. */
export function WorkerGuardBanner({ paneId, guard, onChange }: { paneId: string; guard: WorkerGuard | undefined; onChange: (g: WorkerGuard) => void }) {
  const setError = useStore((s) => s.setError);
  const [busy, setBusy] = useState(false);
  if (!guard?.retry.capped) return null;
  const release = (): void => {
    setBusy(true);
    void daemon
      .call('worker.releaseRetry', { paneId })
      .then(onChange)
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="guard-band" data-testid="guard-band">
      <span>Chegou ao teto de {guard.retry.cap} correções.</span>
      <button className="primary" disabled={busy} data-testid="guard-release" onClick={release}>
        Liberar mais {guard.retry.cap}
      </button>
    </div>
  );
}
