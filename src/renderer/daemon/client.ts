import type { ErrorCode, MethodName, MethodParams, MethodResult, TopicData, TopicName } from '../../shared/protocol.js';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'failed';

/** Control message pushed by the main process (`{t:'ui', op, ...}` without the `t`). */
export interface UiMessage {
  op: string;
  paneId?: string;
  projectId?: string;
  [key: string]: unknown;
}

export class RpcCallError extends Error {
  constructor(
    readonly code: ErrorCode | 'DISCONNECTED',
    message: string,
  ) {
    super(message);
  }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

type Listener = (data: unknown) => void;

/** Typed RPC client over the MessagePort the main process hands to the page. */
export class DaemonClient {
  private port: MessagePort | undefined;
  private listening = false;
  private state: ConnectionState = 'connecting';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly queue: { id: number; text: string }[] = [];
  private readonly topics = new Map<string, Set<Listener>>();
  private readonly stateListeners = new Set<(s: ConnectionState) => void>();
  private readonly mainPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly uiListeners = new Set<(msg: UiMessage) => void>();

  get connectionState(): ConnectionState {
    return this.state;
  }

  /** Listens for the port from the preload. Call once at startup. */
  listen(): void {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('message', (e: MessageEvent) => {
      if (e.source !== window || e.data !== 'quadro:port' || e.ports.length === 0) return;
      const port = e.ports[0];
      if (port) this.attach(port);
    });
  }

  private attach(port: MessagePort): void {
    if (this.port === port) return;
    this.port?.close();
    this.port = port;
    port.onmessage = (ev: MessageEvent) => this.onMessage(ev.data);
    port.start();
  }

  private setState(s: ConnectionState): void {
    if (this.state === s) return;
    this.state = s;
    if (s !== 'connected') this.failInFlight();
    for (const l of this.stateListeners) l(s);
    if (s === 'connected') this.flushQueue();
  }

  private failInFlight(): void {
    const queued = new Set(this.queue.map((q) => q.id));
    for (const [id, p] of this.pending) {
      if (queued.has(id)) continue;
      this.pending.delete(id);
      p.reject(new RpcCallError('DISCONNECTED', 'connection to the daemon was lost'));
    }
  }

  private flushQueue(): void {
    for (const q of this.queue.splice(0)) this.port?.postMessage(q.text);
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') {
      const m = data as { t?: string; state?: ConnectionState; id?: number; op?: string; ok?: boolean; result?: unknown; error?: string };
      if (m.t === 'bridge' && m.state) this.setState(m.state);
      else if (m.t === 'ui' && typeof m.op === 'string') {
        const { t: _t, ...msg } = data as UiMessage & { t: string };
        for (const l of this.uiListeners) l(msg);
      } else if (m.t === 'main-res' && typeof m.id === 'number') {
        const p = this.mainPending.get(m.id);
        this.mainPending.delete(m.id);
        if (p && m.ok) p.resolve(m.result);
        else if (p) p.reject(new Error(m.error ?? 'main error'));
      }
      return;
    }
    let f: { t?: string; id?: number; ok?: boolean; result?: unknown; error?: { code: ErrorCode; message: string }; topic?: string; data?: unknown };
    try {
      f = JSON.parse(data) as typeof f;
    } catch {
      return;
    }
    if (f.t === 'res' && typeof f.id === 'number') {
      const p = this.pending.get(f.id);
      if (!p) return;
      this.pending.delete(f.id);
      if (f.ok) p.resolve(f.result);
      else p.reject(new RpcCallError(f.error?.code ?? 'INTERNAL', f.error?.message ?? 'error'));
    } else if (f.t === 'evt' && typeof f.topic === 'string') {
      for (const l of this.topics.get(f.topic) ?? []) l(f.data);
    }
  }

  call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    const id = this.nextId++;
    const text = JSON.stringify({ t: 'req', id, method, params });
    return new Promise<MethodResult<M>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      if (this.state === 'connected' && this.port) this.port.postMessage(text);
      else this.queue.push({ id, text });
    });
  }

  on<T extends TopicName>(topic: T, cb: (data: TopicData<T>) => void): () => void {
    let set = this.topics.get(topic);
    if (!set) this.topics.set(topic, (set = new Set()));
    set.add(cb as Listener);
    return () => set.delete(cb as Listener);
  }

  /** Control messages pushed by the main process (e.g. focus a pane after a notification click). */
  onUi(cb: (msg: UiMessage) => void): () => void {
    this.uiListeners.add(cb);
    return () => this.uiListeners.delete(cb);
  }

  onState(cb: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  /** Asks the main process for a folder via the control channel. Resolves null when cancelled. */
  pickFolder(): Promise<string | null> {
    return this.main<string | null>('pick-folder');
  }

  /** "Salvar como" for a text file in the main process; resolves with the saved path, or null when cancelled. */
  saveTextFile(defaultName: string, content: string): Promise<string | null> {
    return this.main<string | null>('save-text-file', { defaultName, content });
  }

  /** Calls an operation registered in the main process (window controls, folder picker, updates). */
  main<T = unknown>(op: string, args?: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.mainPending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.port?.postMessage({ t: 'main', id, op, args });
    });
  }
}

export const daemon = new DaemonClient();
