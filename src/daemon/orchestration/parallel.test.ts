import { describe, expect, it } from 'vitest';
import { isolateDecision, parallelRefusal, type TeamWorker } from './parallel.js';

const w = (n: number, status: string, implementer = true): TeamWorker => ({ id: `w${n}`, number: n, title: `worker ${n}`, status, implementer });

describe('parallelRefusal', () => {
  it('counts starting, working and awaiting approval; default cap is 3', () => {
    expect(parallelRefusal([w(1, 'working'), w(2, 'awaiting_approval'), w(3, 'idle')])).toBeUndefined();
    const r = parallelRefusal([w(1, 'working'), w(2, 'awaiting_approval'), w(3, 'starting'), w(4, 'idle')]);
    expect(r).toContain('limit is 3');
    expect(r).toContain('#1 worker 1 (working)');
    expect(r).not.toContain('#4');
  });
  it('uses the charter cap and leaves out the worker receiving the message', () => {
    expect(parallelRefusal([w(1, 'working')], 1)).toContain('limit is 1');
    expect(parallelRefusal([w(1, 'working')], 1, 'w1')).toBeUndefined();
  });
});

describe('isolateDecision', () => {
  it('without a charter or with never keeps what the lead asked', () => {
    expect(isolateDecision(undefined, false, true, [w(1, 'working')])).toEqual({ isolate: false });
    expect(isolateDecision('never', true, true, [])).toEqual({ isolate: true });
  });
  it('auto isolates the second implementer working at the same time, not a reviewer', () => {
    expect(isolateDecision('auto', false, true, [w(1, 'idle')])).toEqual({ isolate: false });
    expect(isolateDecision('auto', false, true, [w(1, 'working')])).toMatchObject({ isolate: true, reason: expect.stringContaining('#1') });
    expect(isolateDecision('auto', false, true, [w(1, 'working', false)])).toEqual({ isolate: false });
    expect(isolateDecision('auto', false, false, [w(1, 'working')])).toEqual({ isolate: false });
  });
  it('always isolates every implementer', () => {
    expect(isolateDecision('always', false, true, [])).toMatchObject({ isolate: true });
  });
});
