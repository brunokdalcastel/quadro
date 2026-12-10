import { describe, expect, it, vi } from 'vitest';
import type { Store } from '../store/index.js';
import type { RpcRouter } from '../server/rpc.js';
import { nullLogger } from '../log.js';
import { mapClaudeLine, newClaudeState } from '../harnesses/claude/claudeEvents.js';
import { mapCodexNotification, newCodexState } from '../harnesses/codex/mapEvents.js';
import { mapAgyUpdate, newAgyState } from '../harnesses/agy/mapUpdates.js';
import { mergeQuotaWindows, UsageService } from './usageService.js';

function fakeStore(agentByPane: Record<string, string>) {
  const settings = new Map<string, unknown>();
  const store = {
    settings: { get: (k: string) => settings.get(k), set: (k: string, v: unknown) => void settings.set(k, v), delete: (k: string) => void settings.delete(k) },
    panes: { get: (id: string) => (agentByPane[id] ? { id, kind: 'agent', config: { agent: agentByPane[id] } } : undefined) },
  } as unknown as Store;
  return { store, settings };
}

describe('UsageService', () => {
  it('stores usage events per CLI, broadcasts and persists them', () => {
    const { store, settings } = fakeStore({ p1: 'claude', p2: 'antigravity' });
    const broadcast = vi.fn();
    const svc = new UsageService({ store, router: { broadcast } as unknown as RpcRouter, log: nullLogger });
    svc.ingest('p1', { type: 'usage', kind: 'quota', windows: [{ id: 'five_hour', label: '5 h', used: 0.2 }] });
    svc.ingest('p2', { type: 'usage', kind: 'context', windows: [{ id: 'context', label: 'contexto', used: 0.5 }] });
    svc.ingest('p1', { type: 'status', status: 'idle' }); // not a usage event
    svc.ingest('ghost', { type: 'usage', kind: 'quota', windows: [{ id: 'x', label: 'x', used: 1 }] }); // unknown pane
    expect(svc.list().map((e) => [e.agent, e.kind])).toEqual([['claude', 'quota'], ['antigravity', 'context']]);
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(broadcast.mock.calls[0]?.[0]).toBe('usage.update');
    expect(settings.get('usage.snapshot')).toHaveLength(2);
  });

  it('a single-window quota event keeps the other live window', () => {
    const now = 1_800_000_000_000;
    const live = now / 1000 + 3600;
    const prev = {
      agent: 'claude' as const,
      kind: 'quota' as const,
      updatedAt: now,
      windows: [
        { id: 'five_hour', label: '5 h', used: 0.2, resetsAt: live },
        { id: 'seven_day', label: '7 dias', used: 0.5, resetsAt: live },
      ],
    };
    const merged = mergeQuotaWindows(prev, 'quota', [{ id: 'seven_day', label: '7 dias', used: 0.6, resetsAt: live }], now);
    expect(merged.map((w) => [w.id, w.used])).toEqual([['five_hour', 0.2], ['seven_day', 0.6]]);
    const expired = { ...prev, windows: [{ ...prev.windows[0]!, resetsAt: now / 1000 - 1 }] };
    expect(mergeQuotaWindows(expired, 'quota', [{ id: 'seven_day', label: '7 dias', used: 0.6 }], now).map((w) => w.id)).toEqual(['seven_day']);
    expect(mergeQuotaWindows(prev, 'context', [{ id: 'context', label: 'contexto', used: 0.1 }], now)).toHaveLength(1);
  });

  it('restores the last snapshot after a restart', () => {
    const { store } = fakeStore({ p1: 'claude' });
    const first = new UsageService({ store, router: { broadcast: vi.fn() } as unknown as RpcRouter, log: nullLogger });
    first.ingest('p1', { type: 'usage', kind: 'quota', windows: [{ id: 'five_hour', label: '5 h', used: 0.4 }] });
    const second = new UsageService({ store, router: { broadcast: vi.fn() } as unknown as RpcRouter, log: nullLogger });
    expect(second.list()[0]?.windows[0]?.used).toBe(0.4);
  });

  it('refresh reads Codex without a running agent and keeps the plan', async () => {
    const { store } = fakeStore({});
    const svc = new UsageService({
      store,
      router: { broadcast: vi.fn() } as unknown as RpcRouter,
      log: nullLogger,
      readCodex: async () => ({ windows: [{ id: 'primary', label: '5 h', used: 0.1 }], plan: 'plus' }),
    });
    const list = await svc.refresh();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ agent: 'codex', kind: 'quota', plan: 'plus' });
  });
});

describe('CLI usage mappers', () => {
  it('claude: rate_limit_event becomes a quota usage event', () => {
    const evs = mapClaudeLine({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.14 }, seven_day: { utilization: 0.81 } } } }, newClaudeState());
    expect(evs).toEqual([{ type: 'usage', kind: 'quota', windows: [{ id: 'five_hour', label: '5 h', used: 0.14 }, { id: 'seven_day', label: '7 dias', used: 0.81 }] }]);
  });
  it('codex: account/rateLimits/updated becomes a quota usage event', () => {
    const evs = mapCodexNotification('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: null }, secondary: null, planType: 'pro' } }, newCodexState());
    expect(evs).toEqual([{ type: 'usage', kind: 'quota', windows: [{ id: 'primary', label: '5 h', used: 0.3 }], plan: 'pro' }]);
  });
  it('agy: usage_update becomes a context usage event and the pane context event', () => {
    const evs = mapAgyUpdate({ sessionUpdate: 'usage_update', used: 50, size: 200 } as never, newAgyState());
    expect(evs).toEqual([
      { type: 'usage', kind: 'context', windows: [{ id: 'context', label: 'contexto', used: 0.25 }] },
      { type: 'context', used: 50, size: 200 },
    ]);
  });
});
