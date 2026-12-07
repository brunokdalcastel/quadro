import { z } from 'zod';
import {
  Methods,
  ReqSchema,
  isMethodName,
  type ErrorCode,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type Res,
  type TopicData,
  type TopicName,
} from '../../shared/protocol.js';
import type { Logger } from '../log.js';

export class RpcError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface Connection {
  send(text: string): void;
}

export type Handler<M extends MethodName> = (params: MethodParams<M>) => MethodResult<M> | Promise<MethodResult<M>>;

function describeIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}

export class RpcRouter {
  private readonly handlers = new Map<string, (params: unknown) => unknown>();
  private readonly connections = new Set<Connection>();
  private readonly taps = new Set<(topic: TopicName, data: unknown) => void>();

  constructor(private readonly log: Logger) {}

  register<M extends MethodName>(method: M, handler: Handler<M>): void {
    this.handlers.set(method, handler as (params: unknown) => unknown);
  }

  addConnection(c: Connection): void {
    this.connections.add(c);
  }
  removeConnection(c: Connection): void {
    this.connections.delete(c);
  }
  get connectionCount(): number {
    return this.connections.size;
  }

  /** Observes every broadcast inside the daemon (after it went out). Returns an unsubscribe function. */
  tap(fn: (topic: TopicName, data: unknown) => void): () => void {
    this.taps.add(fn);
    return () => this.taps.delete(fn);
  }

  broadcast<T extends TopicName>(topic: T, data: TopicData<T>): void {
    this.send(topic, data);
    for (const fn of this.taps) {
      try {
        fn(topic, data);
      } catch (e) {
        this.log.warn('broadcast tap failed', { topic, err: String(e) });
      }
    }
  }

  private send(topic: TopicName, data: unknown): void {
    const text = JSON.stringify({ t: 'evt', topic, data });
    for (const c of this.connections) {
      try {
        c.send(text);
      } catch (e) {
        this.log.warn('broadcast send failed', { topic, err: String(e) });
      }
    }
  }

  /** Handles one raw text frame and returns the response frame. Never throws. */
  async handle(raw: string): Promise<Res> {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return fail(0, 'BAD_REQUEST', 'invalid JSON');
    }
    const parsed = ReqSchema.safeParse(json);
    if (!parsed.success) {
      const id = (json as { id?: unknown } | null)?.id;
      return fail(typeof id === 'number' && Number.isInteger(id) && id >= 0 ? id : 0, 'BAD_REQUEST', describeIssues(parsed.error));
    }
    const { id, method, params } = parsed.data;
    if (!isMethodName(method) || !this.handlers.has(method)) {
      return fail(id, 'NOT_FOUND', `unknown method: ${method}`);
    }
    const p = Methods[method].params.safeParse(params ?? {});
    if (!p.success) return fail(id, 'BAD_REQUEST', describeIssues(p.error));
    try {
      const result = await (this.handlers.get(method) as (x: unknown) => unknown)(p.data);
      return { t: 'res', id, ok: true, result };
    } catch (e) {
      if (e instanceof RpcError) return fail(id, e.code, e.message);
      this.log.error('handler failed', { method, err: e instanceof Error ? e.message : String(e) });
      return fail(id, 'INTERNAL', 'internal error');
    }
  }
}

function fail(id: number, code: ErrorCode, message: string): Res {
  return { t: 'res', id, ok: false, error: { code, message } };
}
