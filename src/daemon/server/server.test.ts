import { describe, expect, it } from 'vitest';
import { checkOriginAndHost, checkRequest } from './http.js';
import { RpcRouter, RpcError } from './rpc.js';
import { nullLogger } from '../log.js';

describe('http guards', () => {
  const port = 4321;
  const host = `127.0.0.1:${port}`;

  it('rejects any Origin header with 403', () => {
    const r = checkRequest({ host, origin: 'http://evil.example', authorization: 'Bearer t' }, port, 't');
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(checkOriginAndHost({ host, origin: '' }, port)).toMatchObject({ ok: false, status: 403 });
  });

  it('rejects a wrong Host (DNS rebinding) with 403', () => {
    expect(checkRequest({ host: `evil.example:${port}`, authorization: 'Bearer t' }, port, 't')).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest({ host: `localhost:${port}`, authorization: 'Bearer t' }, port, 't')).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest({ authorization: 'Bearer t' }, port, 't')).toMatchObject({ ok: false, status: 403 });
  });

  it('requires the bearer token (401)', () => {
    expect(checkRequest({ host }, port, 't')).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest({ host, authorization: 'Bearer x' }, port, 't')).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest({ host, authorization: 't' }, port, 't')).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest({ host, authorization: 'Bearer t' }, port, 't')).toEqual({ ok: true });
  });
});

describe('RpcRouter', () => {
  const req = (o: object) => JSON.stringify({ t: 'req', ...o });

  function router() {
    const r = new RpcRouter(nullLogger);
    r.register('projects.close', ({ id }) => {
      if (id === 'missing') throw new RpcError('NOT_FOUND', 'project not found');
      if (id === 'boom') throw new Error('secret internals');
      return {};
    });
    return r;
  }

  it('answers valid requests', async () => {
    expect(await router().handle(req({ id: 7, method: 'projects.close', params: { id: 'a' } }))).toEqual({
      t: 'res',
      id: 7,
      ok: true,
      result: {},
    });
  });

  it('rejects invalid params with BAD_REQUEST', async () => {
    const res = await router().handle(req({ id: 1, method: 'projects.close', params: { id: 42 } }));
    expect(res).toMatchObject({ t: 'res', id: 1, ok: false, error: { code: 'BAD_REQUEST' } });
    const none = await router().handle(req({ id: 2, method: 'projects.close' }));
    expect(none).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
  });

  it('rejects malformed frames with BAD_REQUEST', async () => {
    expect(await router().handle('not json')).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    expect(await router().handle(JSON.stringify({ t: 'req', id: 'x' }))).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
  });

  it('returns NOT_FOUND for unknown or unregistered methods', async () => {
    expect(await router().handle(req({ id: 3, method: 'nope' }))).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await router().handle(req({ id: 4, method: 'panes.list', params: { projectId: 'p' } }))).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
  });

  it('keeps stable error codes and hides internal error details', async () => {
    expect(await router().handle(req({ id: 5, method: 'projects.close', params: { id: 'missing' } }))).toMatchObject({
      error: { code: 'NOT_FOUND', message: 'project not found' },
    });
    const res = await router().handle(req({ id: 6, method: 'projects.close', params: { id: 'boom' } }));
    expect(res).toMatchObject({ ok: false, error: { code: 'INTERNAL', message: 'internal error' } });
  });

  it('broadcasts events to every connection', () => {
    const r = router();
    const a: string[] = [];
    const b: string[] = [];
    r.addConnection({ send: (t) => a.push(t) });
    const cb = { send: (t: string) => b.push(t) };
    r.addConnection(cb);
    r.removeConnection(cb);
    r.broadcast('pane.deleted', { id: 'x', projectId: 'p' });
    expect(JSON.parse(a[0] as string)).toEqual({ t: 'evt', topic: 'pane.deleted', data: { id: 'x', projectId: 'p' } });
    expect(b).toHaveLength(0);
  });
});
