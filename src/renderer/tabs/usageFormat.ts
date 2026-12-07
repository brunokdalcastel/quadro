export type Level = 'ok' | 'warn' | 'bad';

export const pct = (used: number): number => Math.round(Math.min(1, Math.max(0, used)) * 100);

export function level(used: number): Level {
  if (used >= 0.9) return 'bad';
  if (used >= 0.7) return 'warn';
  return 'ok';
}

/** "agora", "há 5 min", "há 3 h", "há 2 dias". */
export function ageText(updatedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - updatedAt) / 1000));
  if (s < 45) return 'agora';
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}

/** "renova em 2 h 10 min" for a unix-seconds reset time. */
export function resetText(resetsAt: number | undefined, now: number): string | undefined {
  if (resetsAt === undefined) return undefined;
  const mins = Math.round((resetsAt * 1000 - now) / 60_000);
  if (mins <= 0) return 'já renovou';
  if (mins < 60) return `renova em ${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `renova em ${h} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
  return `renova em ${Math.round(h / 24)} dias`;
}

/** Highest usage across the windows of an entry (0 when there is none). */
export function worstUsed(windows: readonly { used: number }[]): number {
  return windows.reduce((m, w) => Math.max(m, w.used), 0);
}

/** A quota window whose reset time has passed: its stored % no longer says anything. */
export function isExpired(w: { resetsAt?: number | undefined }, now: number): boolean {
  return w.resetsAt !== undefined && w.resetsAt * 1000 <= now;
}

/** Windows still worth showing a % for (drops the ones that already reset). */
export function liveWindows<T extends { resetsAt?: number | undefined }>(windows: readonly T[], now: number): T[] {
  return windows.filter((w) => !isExpired(w, now));
}

/** "5 h 52%" or "5 h: renovou" for an expired window. */
export function windowText(w: { label: string; used: number; resetsAt?: number | undefined }, now: number, sep = ' '): string {
  if (isExpired(w, now)) return `${w.label}${sep === ' ' ? '' : ':'} renovou, sem dado novo`;
  const reset = resetText(w.resetsAt, now);
  return `${w.label}${sep}${pct(w.used)}%${reset ? ` (${reset})` : ''}`;
}
