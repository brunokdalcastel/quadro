const LABEL = { completed: '', interrupted: 'interrompido', error: 'turno com erro' } as const;

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** "23/11 15:32" in local time. */
export function fmtStamp(ts: number): string {
  const d = new Date(ts);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Discreet line closing a turn: when it ended, how long it took and, if not normal, why it stopped. */
export function TurnEnd({ reason, durationMs, ts }: { reason: keyof typeof LABEL; durationMs: number | undefined; ts: number }) {
  const parts = [fmtStamp(ts), ...(durationMs !== undefined ? [fmtDuration(durationMs)] : []), ...(LABEL[reason] ? [LABEL[reason]] : [])];
  return <div className={`ag-item ag-turn${reason === 'completed' ? '' : ` ag-turn-${reason}`}`}>{parts.join(' · ')}</div>;
}
