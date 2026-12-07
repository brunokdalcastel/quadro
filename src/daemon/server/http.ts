import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentRole } from '../../shared/types.js';
import { APP_VERSION } from '../../shared/version.js';
import type { Logger } from '../log.js';
import { safeEqual } from '../security/token.js';

export type GuardResult = { ok: true } | { ok: false; status: number; message: string };

/** Browsers always send Origin on cross-site requests; our clients never do. Host check stops DNS rebinding. */
export function checkOriginAndHost(headers: IncomingHttpHeaders, port: number): GuardResult {
  if (headers.origin !== undefined) return { ok: false, status: 403, message: 'origin not allowed' };
  if (headers.host !== `127.0.0.1:${port}`) return { ok: false, status: 403, message: 'host not allowed' };
  return { ok: true };
}

export function checkBearer(headers: IncomingHttpHeaders, token: string): GuardResult {
  const auth = headers.authorization;
  const m = typeof auth === 'string' ? /^Bearer (.+)$/.exec(auth) : null;
  if (!m || !safeEqual(m[1] as string, token)) return { ok: false, status: 401, message: 'unauthorized' };
  return { ok: true };
}

/** Both guards, in order: Origin/Host first (403), then token (401). */
export function checkRequest(headers: IncomingHttpHeaders, port: number, token: string): GuardResult {
  const g = checkOriginAndHost(headers, port);
  return g.ok ? checkBearer(headers, token) : g;
}

export function serverPort(server: Server): number {
  const a = server.address();
  if (!a || typeof a === 'string') throw new Error('server is not listening');
  return (a as AddressInfo).port;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

/** Authenticated caller of a /control/* route (a pane capability token, not the UI token). */
export interface ControlCaller {
  paneId: string;
  role: AgentRole;
}

export interface HttpOptions {
  token: string;
  /** Resolves a pane token; /control/* routes accept only these. */
  resolvePaneToken?: (token: string) => ControlCaller | null;
  /** Handles /control/* once the caller is authenticated. */
  control?: (req: IncomingMessage, res: ServerResponse, url: URL, caller: ControlCaller) => void | Promise<void>;
  log: Logger;
  startedAt: number;
}

export function createHttpServer(opts: HttpOptions): Server {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/control/')) {
      const og = checkOriginAndHost(req.headers, serverPort(server));
      const m = typeof req.headers.authorization === 'string' ? /^Bearer (.+)$/.exec(req.headers.authorization) : null;
      const caller = og.ok && m && opts.resolvePaneToken ? opts.resolvePaneToken(m[1] as string) : null;
      if (!og.ok) return sendJson(res, og.status, { error: og.message });
      if (!caller || !opts.control) return sendJson(res, 401, { error: 'unauthorized' });
      Promise.resolve(opts.control(req, res, url, caller)).catch((e: unknown) => {
        opts.log.error('control route failed', { path: url.pathname, err: e instanceof Error ? e.message : String(e) });
        if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
        else res.end();
      });
      return;
    }
    const guard = checkRequest(req.headers, serverPort(server), opts.token);
    if (!guard.ok) {
      sendJson(res, guard.status, { error: guard.message });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        pid: process.pid,
        version: APP_VERSION,
        uptime: Math.round((Date.now() - opts.startedAt) / 1000),
      });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  });
  server.requestTimeout = 30_000;
  return server;
}

/** Listens on 127.0.0.1 with an OS-assigned port; resolves with that port. */
export function listenLoopback(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(serverPort(server));
    });
  });
}
