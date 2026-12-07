import { app, dialog, MessageChannelMain, type BrowserWindow, type MessagePortMain } from 'electron';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import { WS_MAX_PAYLOAD } from '../shared/limits.js';
import { ensureDaemon, type DaemonEndpoint } from './daemonLauncher.js';

export type BridgeState = 'connected' | 'reconnecting' | 'failed';

const BACKOFF_START = 250;
const BACKOFF_MAX = 5000;
const RELAUNCH_AFTER = 3;
/** Request ids at or above this belong to the main process; the renderer's ids start at 1. */
const INTERNAL_ID_BASE = 1_000_000_000;

interface InternalPending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** True when the frame is a request for a method only the main process may call. */
export function isMainOnlyFrame(text: string): boolean {
  return text.includes('daemon.shutdown');
}

/**
 * Relays frames between the daemon WebSocket and the renderer MessagePort without
 * interpreting them. Strings are daemon frames; objects are bridge/main control messages.
 */
export class DaemonBridge {
  private ws: WebSocket | undefined;
  private port: MessagePortMain | undefined;
  private endpoint: DaemonEndpoint;
  private backoff = BACKOFF_START;
  private failures = 0;
  private state: BridgeState = 'reconnecting';
  private closed = false;
  private timer: NodeJS.Timeout | undefined;
  private nextInternalId = INTERNAL_ID_BASE;
  private readonly internal = new Map<number, InternalPending>();
  private readonly frameTaps = new Set<(text: string) => void>();
  private readonly connectTaps = new Set<() => void>();
  private readonly mainOps = new Map<string, (args: unknown) => unknown>();

  constructor(
    endpoint: DaemonEndpoint,
    private readonly getWindow: () => BrowserWindow | undefined,
  ) {
    this.endpoint = endpoint;
    this.onMainOp('pick-folder', () => this.pickFolder());
    this.onMainOp('save-text-file', (args) => this.saveTextFile(args));
  }

  start(): void {
    this.connect();
  }

  /** Hands a fresh MessagePort to the (re)loaded renderer. */
  attachRenderer(win: BrowserWindow): void {
    this.port?.close();
    const { port1, port2 } = new MessageChannelMain();
    this.port = port1;
    port1.on('message', (e) => this.fromRenderer(e.data));
    port1.start();
    win.webContents.postMessage('quadro:port', null, [port2]);
    this.post({ t: 'bridge', state: this.state });
  }

  /** Observes every text frame from the daemon without altering what the renderer receives. */
  onFrame(cb: (text: string) => void): void {
    this.frameTaps.add(cb);
  }

  /** Runs `cb` every time the daemon connection is (re)established. */
  onConnected(cb: () => void): void {
    this.connectTaps.add(cb);
  }

  /** Sends a control message to the renderer (e.g. focus a pane). */
  postUi(msg: Record<string, unknown>): void {
    this.post({ t: 'ui', ...msg });
  }

  /** Main-process RPC to the daemon; responses never reach the renderer. */
  call(method: string, params: unknown, timeoutMs = 5000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return reject(new Error('daemon not connected'));
      const id = this.nextInternalId++;
      const timer = setTimeout(() => {
        this.internal.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.internal.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ t: 'req', id, method, params }));
    });
  }

  /** True (and handled) when the frame answers a main-process request. */
  private consumeInternal(text: string): boolean {
    const head = /^\{"t":"res","id":(\d+)/.exec(text.slice(0, 40));
    if (!head || Number(head[1]) < INTERNAL_ID_BASE) return false;
    let f: { id?: unknown; ok?: unknown; result?: unknown; error?: { message?: string } };
    try {
      f = JSON.parse(text) as typeof f;
    } catch {
      return false;
    }
    if (typeof f.id !== 'number') return false;
    const p = this.internal.get(f.id);
    if (p) {
      this.internal.delete(f.id);
      clearTimeout(p.timer);
      if (f.ok) p.resolve(f.result);
      else p.reject(new Error(f.error?.message ?? 'daemon error'));
    }
    return true;
  }

  private post(msg: unknown): void {
    try {
      this.port?.postMessage(msg);
    } catch {
      /* renderer gone */
    }
  }

  private setState(state: BridgeState): void {
    this.state = state;
    this.post({ t: 'bridge', state });
  }

  private fromRenderer(data: unknown): void {
    if (typeof data === 'string') {
      if (isMainOnlyFrame(data)) {
        this.post(JSON.stringify({ t: 'res', id: 0, ok: false, error: { code: 'FORBIDDEN', message: 'method not allowed from the UI' } }));
        return;
      }
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data);
      return;
    }
    const msg = data as { t?: string; id?: number; op?: string; args?: unknown } | null;
    if (msg?.t !== 'main' || typeof msg.id !== 'number' || typeof msg.op !== 'string') return;
    const id = msg.id;
    const handler = this.mainOps.get(msg.op);
    if (!handler) {
      this.post({ t: 'main-res', id, ok: false, error: `unknown op ${msg.op}` });
      return;
    }
    void Promise.resolve()
      .then(() => handler(msg.args))
      .then(
        (result) => this.post({ t: 'main-res', id, ok: true, result: result ?? null }),
        (e: unknown) => this.post({ t: 'main-res', id, ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
  }

  /** Registers an operation the renderer can call through the control channel (`{t:'main', op, args}`). */
  onMainOp(op: string, handler: (args: unknown) => unknown): void {
    this.mainOps.set(op, handler);
  }

  private async pickFolder(): Promise<string | null> {
    const win = this.getWindow();
    const opts = { properties: ['openDirectory' as const] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  }

  /**
   * "Salvar como" for a text file (Markdown export): starts in the folder of the last export (or
   * Documents), writes the file and remembers its folder in the daemon settings. Null when cancelled.
   */
  private async saveTextFile(args: unknown): Promise<string | null> {
    const a = (args ?? {}) as { defaultName?: unknown; content?: unknown };
    if (typeof a.defaultName !== 'string' || typeof a.content !== 'string') throw new Error('invalid save-text-file arguments');
    const last = await this.call('export.lastDir', {}).then(
      (r) => (r as { dir?: unknown }).dir,
      () => undefined,
    );
    const dir = typeof last === 'string' && last !== '' ? last : app.getPath('documents');
    const opts = {
      defaultPath: join(dir, a.defaultName),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    };
    const win = this.getWindow();
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, a.content, 'utf8');
    await this.call('export.setLastDir', { dir: dirname(r.filePath) }).catch(() => undefined);
    return r.filePath;
  }

  private connect(): void {
    if (this.closed) return;
    const ws = new WebSocket(`ws://127.0.0.1:${this.endpoint.port}/ui`, {
      headers: { authorization: `Bearer ${this.endpoint.token}` },
      maxPayload: WS_MAX_PAYLOAD, // Markdown exports can be up to 16 MB
    });
    this.ws = ws;
    ws.on('open', () => {
      this.backoff = BACKOFF_START;
      this.failures = 0;
      this.setState('connected');
      for (const cb of this.connectTaps) cb();
    });
    ws.on('message', (d) => {
      const text = d.toString();
      if (this.consumeInternal(text)) return;
      for (const cb of this.frameTaps) {
        try {
          cb(text);
        } catch {
          /* a tap must never break the relay */
        }
      }
      this.post(text);
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.closed) return;
      this.failures++;
      this.setState('reconnecting');
      void this.scheduleReconnect();
    });
  }

  private async scheduleReconnect(): Promise<void> {
    if (this.failures >= RELAUNCH_AFTER) {
      try {
        this.endpoint = await ensureDaemon(app.isPackaged);
        this.failures = 0;
      } catch {
        this.setState('failed');
      }
    }
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX);
    this.timer = setTimeout(() => this.connect(), wait);
  }

  close(): void {
    this.closed = true;
    for (const p of this.internal.values()) clearTimeout(p.timer);
    this.internal.clear();
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.port?.close();
  }
}
