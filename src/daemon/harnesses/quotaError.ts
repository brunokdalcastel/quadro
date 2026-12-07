import type { UsageWindow } from '../../shared/usage.js';

/** Text of a usage-limit error. Only applied to the error that ends a turn, never to tool output. */
export const QUOTA_TEXT = /usage limit|rate limit|limit reached|quota|too many requests|\b429\b|hit your limit/i;
/** A Claude `rate_limit_event` with a full window counts for errors this close to it. */
export const RECENT_WINDOW_MS = 60_000;

export interface QuotaInput {
  agent: 'claude' | 'codex';
  /** Message of the turn-ending error. */
  message: string;
  /** The CLI said so itself (Codex `codexErrorInfo` usageLimitExceeded/rateLimitExceeded). */
  structured?: boolean;
  /** Last quota windows the harness saw, and when (ms). */
  recentWindows?: UsageWindow[];
  windowsAt?: number;
  now: number;
}

export type QuotaResult = { quota: true; resetsAt?: number } | { quota: false };

/** The window that most likely caused the limit: a full one, else the most used. */
function limitingWindow(windows: UsageWindow[] | undefined): UsageWindow | undefined {
  if (!windows || windows.length === 0) return undefined;
  return windows.find((w) => w.used >= 1) ?? [...windows].sort((a, b) => b.used - a.used)[0];
}

/**
 * Whether a turn-ending error is the account's usage limit (B4). Two layers: a structured signal when the CLI has
 * one (Codex error info; Claude a window at 100% reported in the last minute), then the error text.
 */
export function classifyQuotaError(i: QuotaInput): QuotaResult {
  const recent = i.windowsAt !== undefined && i.now - i.windowsAt <= RECENT_WINDOW_MS ? i.recentWindows : undefined;
  const fullRecent = i.agent === 'claude' && (recent ?? []).some((w) => w.used >= 1);
  if (!i.structured && !fullRecent && !QUOTA_TEXT.test(i.message)) return { quota: false };
  const w = limitingWindow(i.recentWindows);
  const resetsAt = w?.resetsAt !== undefined && w.resetsAt * 1000 > i.now ? w.resetsAt : undefined;
  return { quota: true, ...(resetsAt !== undefined && { resetsAt }) };
}

/** Codex `codexErrorInfo` values that mean the account's limit. */
export function isCodexQuotaInfo(info: unknown): boolean {
  return info === 'usageLimitExceeded' || info === 'rateLimitExceeded';
}
