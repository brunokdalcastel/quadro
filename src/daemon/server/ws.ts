import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { WS_MAX_PAYLOAD } from '../../shared/limits.js';
import type { Logger } from '../log.js';
import { checkRequest, serverPort } from './http.js';
import type { RpcRouter } from './rpc.js';

function reject(socket: Duplex, status: number, message: string): void {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export interface WsHandle {
  close(): Promise<void>;
}

/**
 * Attaches the /ui WebSocket endpoint. Origin, Host and bearer token are checked
 * on the upgrade request, before any WebSocket is created.
 */
export function attachWebSocket(server: Server, opts: { token: string; router: RpcRouter; log: Logger }): WsHandle {
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });

  server.on('upgrade', (req, socket, head) => {
    const guard = checkRequest(req.headers, serverPort(server), opts.token);
    if (!guard.ok) return reject(socket, guard.status, guard.status === 401 ? 'Unauthorized' : 'Forbidden');
    if (new URL(req.url ?? '/', 'http://127.0.0.1').pathname !== '/ui') return reject(socket, 404, 'Not Found');
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    const conn = { send: (text: string) => ws.send(text) };
    opts.router.addConnection(conn);
    opts.log.info('ui connected', { clients: opts.router.connectionCount });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        ws.close(1003, 'text frames only');
        return;
      }
      void opts.router.handle(data.toString('utf8')).then((res) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(res));
      });
    });
    ws.on('close', () => {
      opts.router.removeConnection(conn);
      opts.log.info('ui disconnected', { clients: opts.router.connectionCount });
    });
    ws.on('error', (e) => opts.log.warn('ws error', { err: e.message }));
  });

  return {
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => resolve());
      }),
  };
}
