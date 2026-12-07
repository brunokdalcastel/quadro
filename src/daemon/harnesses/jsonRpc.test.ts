import { describe, expect, it, vi } from 'vitest';
import { JsonRpcClient, JsonRpcError } from './jsonRpc.js';

function make(timeout?: number) {
  const sent: Record<string, unknown>[] = [];
  const c = new JsonRpcClient({ send: (m) => sent.push(m), ...(timeout !== undefined && { defaultTimeoutMs: timeout }) });
  return { c, sent };
}

describe('JsonRpcClient', () => {
  it('correlates a response with its request', async () => {
    const { c, sent } = make();
    const p = c.request('thread/start', { cwd: 'x' });
    expect(sent[0]).toMatchObject({ jsonrpc: '2.0', id: 1, method: 'thread/start', params: { cwd: 'x' } });
    c.handleMessage({ id: 1, result: { ok: true } });
    await expect(p).resolves.toEqual({ ok: true });
  });

  it('omits params when undefined and numbers ids sequentially', () => {
    const { c, sent } = make();
    void c.request('a').catch(() => {});
    void c.request('b').catch(() => {});
    expect(sent[0]).not.toHaveProperty('params');
    expect(sent[1]).toMatchObject({ id: 2 });
    c.close();
  });

  it('rejects with JsonRpcError on an error response', async () => {
    const { c } = make();
    const p = c.request('x');
    c.handleMessage({ id: 1, error: { code: -32000, message: 'boom' } });
    await expect(p).rejects.toBeInstanceOf(JsonRpcError);
    await expect(p).rejects.toMatchObject({ code: -32000, message: 'boom' });
  });

  it('times out', async () => {
    vi.useFakeTimers();
    try {
      const { c } = make(50);
      const p = c.request('slow');
      const assertion = expect(p).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(60);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores responses with an unknown id', () => {
    const { c } = make();
    expect(() => c.handleMessage({ id: 99, result: 1 })).not.toThrow();
  });

  it('dispatches notifications to specific and wildcard listeners', () => {
    const { c } = make();
    const a = vi.fn();
    const all = vi.fn();
    c.onNotification('turn/completed', a);
    c.onNotification('*', all);
    c.handleMessage({ method: 'turn/completed', params: { n: 1 } });
    c.handleMessage({ method: 'other' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledWith({ n: 1 }, 'turn/completed');
    expect(all).toHaveBeenCalledTimes(2);
  });

  it('survives a throwing listener', () => {
    const { c } = make();
    const ok = vi.fn();
    c.onNotification('m', () => {
      throw new Error('bad');
    });
    c.onNotification('m', ok);
    c.handleMessage({ method: 'm' });
    expect(ok).toHaveBeenCalled();
  });

  it('answers a server request with the handler result (sync and async)', async () => {
    const { c, sent } = make();
    c.onRequest('approve', (p) => ({ decision: (p as { d: string }).d }));
    c.onRequest('approveAsync', async () => 'ok');
    c.handleMessage({ id: 7, method: 'approve', params: { d: 'accept' } });
    c.handleMessage({ id: 'abc', method: 'approveAsync' });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 7, result: { decision: 'accept' } });
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 'abc', result: 'ok' });
  });

  it('answers -32601 for an unhandled server request and -32603 when the handler throws', async () => {
    const { c, sent } = make();
    c.onRequest('boom', () => {
      throw new Error('nope');
    });
    c.handleMessage({ id: 1, method: 'unknown' });
    c.handleMessage({ id: 2, method: 'boom' });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not supported: unknown' } });
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'nope' } });
  });

  it('close() rejects pending requests and blocks new ones', async () => {
    const { c } = make();
    const p = c.request('x');
    c.close(new Error('gone'));
    await expect(p).rejects.toThrow('gone');
    await expect(c.request('y')).rejects.toThrow('gone');
  });

  it('ignores junk messages', () => {
    const { c } = make();
    expect(() => {
      c.handleMessage(null);
      c.handleMessage('str');
      c.handleMessage([1]);
      c.handleMessage({});
    }).not.toThrow();
  });
});
