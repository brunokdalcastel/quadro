import { describe, expect, it } from 'vitest';
import { resolveRules } from '../../shared/rules.js';
import type { Pane } from '../../shared/types.js';
import { nullLogger } from '../log.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { decideSend, RetryCap, RetryCapError, retryKey } from './retryCap.js';

describe('decideSend', () => {
  it('counts rounds 0..cap-1 and refuses from the cap on', () => {
    let s = { count: 0, capped: false };
    for (let i = 1; i <= 3; i++) {
      const d = decideSend(s, 3);
      expect(d.ok).toBe(true);
      expect(d.next).toEqual({ count: i, capped: false });
      s = d.next;
    }
    const d = decideSend(s, 3);
    expect(d.ok).toBe(false);
    expect(d.next).toEqual({ count: 3, capped: true });
    expect(decideSend(d.next, 3).ok).toBe(false);
  });
});

function setup(cap = 3) {
  const store = createStore(openDb(':memory:'));
  const project = store.projects.open('C:/tmp/quadro-retry-test');
  const lead = store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'master', permissionMode: 'ask' } }) as Extract<Pane, { kind: 'agent' }>;
  const worker = store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, ownerPaneId: lead.id, config: { agent: 'claude', role: 'worker', permissionMode: 'ask' } }) as Extract<Pane, { kind: 'agent' }>;
  const sent: { topic: string; data: Record<string, unknown> }[] = [];
  const retries = new RetryCap({
    store,
    router: { broadcast: (topic: string, data: unknown) => void sent.push({ topic, data: data as Record<string, unknown> }) } as never,
    log: nullLogger,
    rulesFor: () => resolveRules(undefined, { retryCap: cap }),
  });
  return { store, worker, retries, sent };
}

describe('RetryCap', () => {
  it('lets cap rounds through, refuses the next, tells the user once', () => {
    const { retries, worker, sent, store } = setup(3);
    retries.reset(worker.id);
    for (let i = 0; i < 3; i++) retries.beforeSend(worker)();
    expect(retries.state(worker.id).retry).toEqual({ count: 3, cap: 3, capped: false });
    expect(() => retries.beforeSend(worker)).toThrow(RetryCapError);
    expect(() => retries.beforeSend(worker)).toThrow(RetryCapError);
    expect(retries.state(worker.id).retry.capped).toBe(true);
    const notifies = sent.filter((m) => m.topic === 'notify');
    expect(notifies).toHaveLength(1);
    expect(notifies[0]?.data['action']).toMatchObject({ method: 'worker.releaseRetry', paneId: worker.id });
    expect(store.events.list(worker.projectId, { kinds: ['retry.capped'] })).toHaveLength(1);
  });

  it('a round only counts once committed', () => {
    const { retries, worker } = setup(2);
    retries.reset(worker.id);
    retries.beforeSend(worker); // delivery failed: no commit
    expect(retries.state(worker.id).retry.count).toBe(0);
  });

  it('close is refused only after the cap was hit', () => {
    const { retries, worker } = setup(1);
    retries.reset(worker.id);
    retries.beforeSend(worker)();
    expect(() => retries.assertClosable(worker)).not.toThrow(); // exactly N rounds, finished well
    expect(() => retries.beforeSend(worker)).toThrow();
    expect(() => retries.assertClosable(worker)).toThrow(RetryCapError);
  });

  it('release zeroes the count, lifts the block and records it', () => {
    const { retries, worker, sent, store } = setup(1);
    retries.reset(worker.id);
    retries.beforeSend(worker)();
    expect(() => retries.beforeSend(worker)).toThrow();
    const g = retries.release(worker.id);
    expect(g.retry).toEqual({ count: 0, cap: 1, capped: false });
    expect(() => retries.beforeSend(worker)).not.toThrow();
    expect(sent.some((m) => m.topic === 'worker.guard')).toBe(true);
    expect(store.events.list(worker.projectId, { kinds: ['retry.released'] })).toHaveLength(1);
  });

  it('persists in settings and forget removes it', () => {
    const { retries, worker, store } = setup(3);
    retries.beforeSend(worker)();
    expect(store.settings.get(retryKey(worker.id))).toEqual({ count: 1, capped: false });
    retries.forget(worker.id);
    expect(store.settings.get(retryKey(worker.id))).toBeUndefined();
  });
});
