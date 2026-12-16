import { describe, expect, it } from 'vitest';
import { PaneTokens } from '../control/paneTokens.js';
import { Approvals } from './approvals.js';

describe('Approvals', () => {
  it('keeps the extra actions of a request (connector "allow always")', async () => {
    const a = new Approvals();
    const plain = a.request('p1', { title: 't', detail: 'd' });
    const withAlways = a.request('p1', { title: 't', detail: 'd', actions: ['allow_always'] });
    const pending = a.pending('p1');
    expect(pending.find((p) => p.approvalId === plain.approvalId)).not.toHaveProperty('actions');
    expect(pending.find((p) => p.approvalId === withAlways.approvalId)?.actions).toEqual(['allow_always']);
    a.resolve(withAlways.approvalId, 'allow_always');
    await expect(withAlways.decision).resolves.toBe('allow_always');
  });

  it('resolves the promise with the decision, once', async () => {
    const seen: string[] = [];
    const a = new Approvals((p, d) => seen.push(`${p.approvalId}:${d}`));
    const { approvalId, decision } = a.request('p1', { title: 't', detail: 'd' });
    expect(a.pending('p1')).toHaveLength(1);
    expect(a.resolve(approvalId, 'allow')).toBe(true);
    await expect(decision).resolves.toBe('allow');
    expect(a.resolve(approvalId, 'deny')).toBe(false);
    expect(seen).toEqual([`${approvalId}:allow`]);
    expect(a.pending('p1')).toEqual([]);
  });

  it('keeps queues per pane and denyPane only touches its pane', async () => {
    const a = new Approvals();
    const r1 = a.request('p1', { title: 'a', detail: '' });
    const r2 = a.request('p2', { title: 'b', detail: '' });
    expect(a.denyPane('p1')).toBe(1);
    await expect(r1.decision).resolves.toBe('deny');
    expect(a.has(r2.approvalId)).toBe(true);
  });

  it('calls onCreated before returning', () => {
    const a = new Approvals();
    const order: string[] = [];
    a.request('p', { title: 't', detail: '' }, () => order.push('created'));
    order.push('returned');
    expect(order).toEqual(['created', 'returned']);
  });
});

describe('PaneTokens', () => {
  it('issues distinct tokens per pane and resolves the role', () => {
    const t = new PaneTokens();
    const a = t.issue('p1', 'master');
    const b = t.issue('p2', 'worker');
    expect(a).not.toBe(b);
    expect(t.resolve(a)).toEqual({ paneId: 'p1', role: 'master' });
    expect(t.resolve(b)).toEqual({ paneId: 'p2', role: 'worker' });
    expect(t.resolve('nope')).toBeNull();
  });

  it('revokes, and re-issuing invalidates the old token', () => {
    const t = new PaneTokens();
    const old = t.issue('p1', 'solo');
    const fresh = t.issue('p1', 'solo');
    expect(t.resolve(old)).toBeNull();
    expect(t.resolve(fresh)).not.toBeNull();
    t.revoke('p1');
    expect(t.resolve(fresh)).toBeNull();
  });
});
