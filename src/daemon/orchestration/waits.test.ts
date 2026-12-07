import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WaitRegistry } from './waits.js';

describe('WaitRegistry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves when the turn ends', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    const p = w.waitForTurnEnd('a', 10_000);
    w.markTurnEnd('a');
    await expect(p).resolves.toBe('done');
  });

  it('times out without an error', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    const p = w.waitForTurnEnd('a', 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(p).resolves.toBe('timeout');
  });

  it('resolves at once when an unread result exists, then not again after consume', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    w.markTurnEnd('a');
    expect(w.hasUnread('a')).toBe(true);
    await expect(w.waitForTurnEnd('a', 1000)).resolves.toBe('done');
    w.consume('a');
    w.markSent('a');
    const p = w.waitForTurnEnd('a', 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toBe('timeout');
  });

  it('a new message makes the old unread result stale', () => {
    const w = new WaitRegistry();
    w.markSent('a');
    w.markTurnEnd('a');
    w.markSent('a');
    expect(w.hasUnread('a')).toBe(false);
  });

  it('returns immediately for a pane with nothing in flight', async () => {
    const w = new WaitRegistry();
    await expect(w.waitForTurnEnd('idle', 1000)).resolves.toBe('done');
  });

  it('does not treat a pane as idle while isBusy says it works', async () => {
    let busy = true;
    const w = new WaitRegistry(() => busy);
    const p = w.waitForTurnEnd('a', 1000);
    busy = false;
    w.markTurnEnd('a');
    await expect(p).resolves.toBe('done');
  });

  it('waitForAny returns the first pane that finishes and cleans up the others', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    w.markSent('b');
    const p = w.waitForAny(['a', 'b'], 10_000);
    w.markTurnEnd('b');
    await expect(p).resolves.toEqual({ paneId: 'b', outcome: 'done' });
    // 'a' finishing later must not throw or resolve anything twice
    w.markTurnEnd('a');
    expect(w.hasUnread('a')).toBe(true);
  });

  it('waitForAny prefers an unread result over an idle pane', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    w.markTurnEnd('a');
    await expect(w.waitForAny(['idle', 'a'], 1000)).resolves.toEqual({ paneId: 'a', outcome: 'done' });
  });

  it('waitForAny times out with no pane', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    w.markSent('b');
    const p = w.waitForAny(['a', 'b'], 2000);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toEqual({ outcome: 'timeout' });
  });

  it('closing a pane releases its waiters with closed', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    const p = w.waitForAny(['a'], 10_000);
    w.markClosed('a');
    await expect(p).resolves.toEqual({ paneId: 'a', outcome: 'closed' });
  });

  it('a zero timeout never blocks', async () => {
    const w = new WaitRegistry();
    w.markSent('a');
    await expect(w.waitForTurnEnd('a', 0)).resolves.toBe('timeout');
  });
});
