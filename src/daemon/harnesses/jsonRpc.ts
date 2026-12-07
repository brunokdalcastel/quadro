/** Minimal JSON-RPC 2.0 client over any line-oriented transport (used by the Codex app-server). */

export type RpcId = number | string;

export interface JsonRpcOptions {
  /** Writes one message; the transport adds the newline. */
  send: (msg: Record<string, unknown>) => void;
  /** Default timeout for `request`, in ms. */
  defaultTimeoutMs?: number;
}

export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'JsonRpcError';
  }
}

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

type NotificationCb = (params: unknown, method: string) => void;
type RequestHandler = (params: unknown) => unknown | Promise<unknown>;

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export class JsonRpcClient {
  private nextId = 1;
  private closed: Error | undefined;
  private readonly pending = new Map<RpcId, Pending>();
  private readonly notifications = new Map<string, NotificationCb[]>();
  private readonly handlers = new Map<string, RequestHandler>();
  private readonly timeoutMs: number;

  constructor(private readonly opts: JsonRpcOptions) {
    this.timeoutMs = opts.defaultTimeoutMs ?? 30_000;
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs: number = this.timeoutMs): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`rpc ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.opts.send({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.opts.send({ jsonrpc: '2.0', method, ...(params !== undefined && { params }) });
  }

  /** `'*'` receives every notification. */
  onNotification(method: string, cb: NotificationCb): void {
    const list = this.notifications.get(method) ?? [];
    list.push(cb);
    this.notifications.set(method, list);
  }

  /** Handler for a server -> client request; its return value is the response `result`. */
  onRequest(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  /** Feeds one parsed message from the transport. Never throws. */
  handleMessage(msg: unknown): void {
    if (!isObj(msg)) return;
    const method = msg['method'];
    const id = msg['id'];
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') void this.serveRequest(id, method, msg['params']);
      else this.dispatchNotification(method, msg['params']);
      return;
    }
    if (typeof id !== 'number' && typeof id !== 'string') return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    const err = msg['error'];
    if (isObj(err)) {
      const code = typeof err['code'] === 'number' ? err['code'] : INTERNAL_ERROR;
      const message = typeof err['message'] === 'string' ? err['message'] : `rpc ${p.method} failed`;
      p.reject(new JsonRpcError(code, message, err['data']));
    } else {
      p.resolve(msg['result']);
    }
  }

  /** Rejects everything pending; later requests fail immediately. */
  close(reason: Error = new Error('rpc connection closed')): void {
    if (this.closed) return;
    this.closed = reason;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(reason);
      this.pending.delete(id);
    }
  }

  private dispatchNotification(method: string, params: unknown): void {
    for (const cb of [...(this.notifications.get(method) ?? []), ...(this.notifications.get('*') ?? [])]) {
      try {
        cb(params, method);
      } catch {
        // a faulty listener must not break the stream
      }
    }
  }

  private async serveRequest(id: RpcId, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    const reply = (m: Record<string, unknown>): void => {
      if (this.closed) return;
      try {
        this.opts.send({ jsonrpc: '2.0', id, ...m });
      } catch {
        // transport gone
      }
    };
    if (!handler) {
      reply({ error: { code: METHOD_NOT_FOUND, message: `method not supported: ${method}` } });
      return;
    }
    try {
      reply({ result: (await handler(params)) ?? null });
    } catch (e) {
      reply({ error: { code: INTERNAL_ERROR, message: e instanceof Error ? e.message : String(e) } });
    }
  }
}
