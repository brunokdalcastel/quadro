import { describe, expect, it } from 'vitest';
import { HandoffTracker } from './handoffTracker.js';

function fakeStore(role: string) {
  const settings = new Map<string, unknown>();
  const events: { kind: string; data: unknown }[] = [];
  const pane = { id: 'w1', projectId: 'p1', kind: 'agent', number: 2, title: 'W', config: { agent: 'claude', role, permissionMode: 'auto' } };
  return {
    events,
    settings,
    store: {
      panes: { get: (id: string) => (id === 'w1' ? pane : undefined) },
      events: { record: (e: { kind: string; data: unknown }) => events.push(e), add: (e: { kind: string; data: unknown }) => events.push(e) },
      settings: { get: (k: string) => settings.get(k), set: (k: string, v: unknown) => settings.set(k, v), delete: (k: string) => settings.delete(k) },
    },
  };
}

describe('HandoffTracker', () => {
  it('keeps the last handoff of a worker and broadcasts it', () => {
    const f = fakeStore('worker');
    const topics: unknown[] = [];
    const t = new HandoffTracker({ store: f.store as never, router: { broadcast: (_: string, d: unknown) => topics.push(d) } as never });
    t.onAgentEvent('w1', { type: 'turn.end', reason: 'completed', lastText: '## Handoff\nStatus: done\nDelivered: x' });
    expect(t.get('w1')).toMatchObject({ status: 'done', missing: false });
    expect(topics).toEqual([{ projectId: 'p1', paneId: 'w1', status: 'done', missing: false }]);
    t.onAgentEvent('w1', { type: 'turn.end', reason: 'completed', lastText: 'no block' });
    expect(t.get('w1')).toEqual({ status: null, missing: true });
    t.onAgentEvent('w1', { type: 'turn.end', reason: 'interrupted', lastText: '## Handoff\nStatus: done' });
    expect(t.get('w1')?.missing).toBe(true);
    t.forget('w1');
    expect(t.get('w1')).toBeUndefined();
  });
  it('ignores leads and solo agents', () => {
    const f = fakeStore('master');
    const t = new HandoffTracker({ store: f.store as never, router: { broadcast: () => undefined } as never });
    t.onAgentEvent('w1', { type: 'turn.end', reason: 'completed', lastText: '## Handoff\nStatus: done' });
    expect(t.get('w1')).toBeUndefined();
  });
});
