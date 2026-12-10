/** How full a pane's conversation is, for the "Contexto N%" meter (0.9). */
export type ContextLevel = 'ok' | 'warn' | 'high';

export const CONTEXT_WARN = 0.7;
export const CONTEXT_HIGH = 0.9;

/** Percent of the window in use (whole number) and its level; without a known window only `ok` and no percent. */
export function contextLevel(used: number, size?: number): { pct?: number; level: ContextLevel } {
  if (size === undefined || !Number.isFinite(size) || size <= 0) return { level: 'ok' };
  const frac = Math.max(0, used) / size;
  const pct = Math.min(100, Math.floor(frac * 100));
  const level: ContextLevel = frac >= CONTEXT_HIGH ? 'high' : frac >= CONTEXT_WARN ? 'warn' : 'ok';
  return { pct, level };
}

/** Short pt-BR token count: "850", "52 mil", "1,2 mi". */
export function formatTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `${Math.round(v / 1000)} mil`;
  const mi = Math.round(v / 100_000) / 10;
  return `${String(mi).replace('.', ',')} mi`;
}

/** Full count with thousands separators, for the tooltip: "52.118". */
export function formatTokensExact(n: number): string {
  return Math.max(0, Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Text of the meter: "Contexto 62%" or, when the window is unknown, "52 mil tokens". */
export function contextLabel(used: number, size?: number): string {
  const { pct } = contextLevel(used, size);
  return pct !== undefined ? `Contexto ${pct}%` : `${formatTokens(used)} tokens`;
}

/** Tooltip: "52.118 / 200.000 tokens" (or just the used count). */
export function contextTitle(used: number, size?: number): string {
  return size !== undefined && size > 0 ? `${formatTokensExact(used)} / ${formatTokensExact(size)} tokens` : `${formatTokensExact(used)} tokens`;
}
