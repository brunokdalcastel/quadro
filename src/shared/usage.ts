import { z } from 'zod';

/** One usage meter: `used` is a fraction 0..1. */
export const UsageWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  used: z.number().min(0).max(1),
  /** Unix seconds when the window resets (quota windows only). */
  resetsAt: z.number().optional(),
});
export type UsageWindow = z.infer<typeof UsageWindowSchema>;

/** `quota` = account limits (5 h / 7 days); `context` = how full the current conversation is. */
export const UsageKindSchema = z.enum(['quota', 'context']);

export const UsageEntrySchema = z.object({
  agent: z.enum(['claude', 'codex', 'antigravity']),
  kind: UsageKindSchema,
  windows: z.array(UsageWindowSchema),
  plan: z.string().optional(),
  updatedAt: z.number(),
});
export type UsageEntry = z.infer<typeof UsageEntrySchema>;

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const CLAUDE_LABELS: Record<string, string> = { five_hour: '5 h', seven_day: '7 dias' };

function claudeLabel(key: string): string {
  return CLAUDE_LABELS[key] ?? key.replace(/_/g, ' ');
}

/** `rate_limit_event.rate_limit_info` from `claude -p --output-format stream-json`. */
export function claudeUsageWindows(info: unknown): UsageWindow[] {
  if (!isObj(info)) return [];
  const out: UsageWindow[] = [];
  const unified = info['unifiedWindows'];
  if (isObj(unified)) {
    for (const [key, w] of Object.entries(unified)) {
      const used = isObj(w) ? num(w['utilization']) : undefined;
      if (used === undefined) continue;
      const resetsAt = isObj(w) ? num(w['resetsAt']) : undefined;
      out.push({ id: key, label: claudeLabel(key), used: clamp01(used), ...(resetsAt !== undefined && { resetsAt }) });
    }
  }
  if (out.length === 0) {
    const key = typeof info['rateLimitType'] === 'string' ? info['rateLimitType'] : undefined;
    const used = num(info['utilization']);
    if (key !== undefined && used !== undefined) {
      const resetsAt = num(info['resetsAt']);
      out.push({ id: key, label: claudeLabel(key), used: clamp01(used), ...(resetsAt !== undefined && { resetsAt }) });
    }
  }
  return out;
}

function durationLabel(mins: number | null | undefined): string | undefined {
  if (mins === null || mins === undefined) return undefined;
  if (mins >= 1440 && mins % 1440 === 0) return mins === 10080 ? '7 dias' : `${mins / 1440} dias`;
  if (mins >= 60) return `${Math.round(mins / 60)} h`;
  return `${mins} min`;
}

/** A Codex `RateLimitSnapshot` (`account/rateLimits/read` and `account/rateLimits/updated`). */
export function codexUsageWindows(snapshot: unknown): { windows: UsageWindow[]; plan?: string } {
  if (!isObj(snapshot)) return { windows: [] };
  const windows: UsageWindow[] = [];
  for (const [id, fallback] of [['primary', 'principal'], ['secondary', 'secundária']] as const) {
    const w = snapshot[id];
    if (!isObj(w)) continue;
    const pct = num(w['usedPercent']);
    if (pct === undefined) continue;
    const resetsAt = num(w['resetsAt']);
    windows.push({ id, label: durationLabel(num(w['windowDurationMins'])) ?? fallback, used: clamp01(pct / 100), ...(resetsAt !== undefined && { resetsAt }) });
  }
  const plan = typeof snapshot['planType'] === 'string' ? snapshot['planType'] : undefined;
  return { windows, ...(plan !== undefined && { plan }) };
}

/** Antigravity only reports how full the conversation context is. */
export function contextWindow(used: number, size: number): UsageWindow | undefined {
  if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0) return undefined;
  return { id: 'context', label: 'contexto', used: clamp01(used / size) };
}
