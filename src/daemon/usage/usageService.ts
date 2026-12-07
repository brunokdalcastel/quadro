import type { AgentEvent } from '../../shared/types.js';
import type { UsageEntry, UsageWindow } from '../../shared/usage.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';

const SETTINGS_KEY = 'usage.snapshot';
type AgentId = UsageEntry['agent'];

/**
 * Quota events may carry only one window (e.g. Claude's `rate_limit_event` without `unifiedWindows`).
 * Keeps the previous windows the new event did not mention, unless they already reset.
 */
export function mergeQuotaWindows(prev: UsageEntry | undefined, kind: UsageEntry['kind'], windows: UsageWindow[], now: number): UsageWindow[] {
  if (kind !== 'quota' || prev?.kind !== 'quota') return windows;
  const ids = new Set(windows.map((w) => w.id));
  const kept = prev.windows.filter((w) => !ids.has(w.id) && (w.resetsAt === undefined || w.resetsAt * 1000 > now));
  if (kept.length === 0) return windows;
  const order = new Map(prev.windows.map((w, i) => [w.id, i]));
  return [...kept, ...windows].sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
}

export interface UsageDeps {
  store: Store;
  router: RpcRouter;
  log: Logger;
  /** Reads Codex's account quota without a conversation (short-lived app-server). */
  readCodex?: () => Promise<{ windows: UsageWindow[]; plan?: string } | undefined>;
}

/**
 * Latest usage per CLI. Claude and Codex report account quota (5 h / 7 days), Antigravity only how full
 * the conversation context is. Values are remembered across restarts and shown with their age.
 */
export class UsageService {
  private readonly entries = new Map<AgentId, UsageEntry>();
  private readonly listeners = new Set<(e: UsageEntry) => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly d: UsageDeps) {
    for (const e of d.store.settings.get<UsageEntry[]>(SETTINGS_KEY) ?? []) this.entries.set(e.agent, e);
  }

  list(): UsageEntry[] {
    return [...this.entries.values()];
  }

  /** Called after each update (team limits, B3). */
  onUpdate(fn: (e: UsageEntry) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Feeds every agent event; keeps only `usage` ones. */
  ingest(paneId: string, e: AgentEvent): void {
    if (e.type !== 'usage') return;
    const pane = this.d.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent') return;
    this.set(pane.config.agent, e.kind, e.windows, e.plan);
  }

  private set(agent: AgentId, kind: UsageEntry['kind'], windows: UsageWindow[], plan?: string): void {
    if (windows.length === 0) return;
    const prev = this.entries.get(agent);
    windows = mergeQuotaWindows(prev, kind, windows, Date.now());
    const entry: UsageEntry = { agent, kind, windows, updatedAt: Date.now(), ...((plan ?? prev?.plan) !== undefined && { plan: (plan ?? prev?.plan) as string }) };
    this.entries.set(agent, entry);
    try {
      this.d.store.settings.set(SETTINGS_KEY, this.list());
    } catch (err) {
      this.d.log.warn('usage persist failed', { err: err instanceof Error ? err.message : String(err) });
    }
    this.d.router.broadcast('usage.update', entry);
    for (const fn of this.listeners) {
      try {
        fn(entry);
      } catch (err) {
        this.d.log.warn('usage listener failed', { err: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  /** Re-reads what can be read without a running agent (Codex). Claude only reports during a turn. */
  async refresh(): Promise<UsageEntry[]> {
    if (this.d.readCodex) {
      const r = await this.d.readCodex();
      if (r) this.set('codex', 'quota', r.windows, r.plan);
    }
    return this.list();
  }

  start(everyMs = 10 * 60_000): void {
    void this.refresh().catch(() => {});
    this.timer = setInterval(() => void this.refresh().catch(() => {}), everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
