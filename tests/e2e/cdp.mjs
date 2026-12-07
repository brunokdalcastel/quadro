// Minimal Chrome DevTools Protocol client over `ws`, enough to drive the Quadro window in the E2E.
import WebSocket from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
};
const MODIFIER_BITS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

/** Waits for the first `page` target on the debugging port and connects to it. */
export async function connect(port, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  let target;
  while (Date.now() < end && !target) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch { /* not listening yet */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error(`no page target on port ${port} after ${timeoutMs} ms`);
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((ok, no) => {
    ws.once('open', ok);
    ws.once('error', no);
  });
  return new Cdp(ws);
}

export class Cdp {
  #ws;
  #id = 0;
  #waiting = new Map();

  constructor(ws) {
    this.#ws = ws;
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.id === undefined) return;
      const w = this.#waiting.get(m.id);
      if (!w) return;
      this.#waiting.delete(m.id);
      if (m.error) w.no(new Error(`${m.error.message} (${w.method})`));
      else w.ok(m.result);
    });
    ws.on('close', () => {
      for (const w of this.#waiting.values()) w.no(new Error('CDP socket closed'));
      this.#waiting.clear();
    });
  }

  send(method, params = {}) {
    const id = ++this.#id;
    return new Promise((ok, no) => {
      this.#waiting.set(id, { ok, no, method });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluates `expr` in the page (promises awaited) and returns its JSON value. */
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }

  /** Polls `expr` until it is truthy; returns that value. */
  async waitFor(expr, timeoutMs = 15_000, label = expr) {
    const end = Date.now() + timeoutMs;
    let last;
    while (Date.now() < end) {
      try {
        last = await this.evaluate(expr);
        if (last) return last;
      } catch (e) {
        last = String(e);
      }
      await sleep(150);
    }
    throw new Error(`timeout (${timeoutMs} ms) waiting for: ${label}${last ? ` · last: ${JSON.stringify(last).slice(0, 200)}` : ''}`);
  }

  /** Center of the first element matching `selector`, in CSS pixels. */
  async center(selector) {
    const sel = JSON.stringify(selector);
    const c = await this.waitFor(
      `(() => { const el = document.querySelector(${sel}); if (!el) return null; el.scrollIntoView({ block: 'nearest' });
        const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`,
      15_000,
      `visible ${selector}`,
    );
    return c;
  }

  /** Real mouse click (pressed + released) at a point. */
  async clickAt(x, y, button = 'left') {
    const buttons = button === 'right' ? 2 : 1;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 });
  }

  /** Clicks the center of `selector` (waits for it to be visible). `opts.offset` shifts the point. */
  async click(selector, opts = {}) {
    const c = await this.center(selector);
    await this.clickAt(c.x + (opts.offset?.x ?? 0), c.y + (opts.offset?.y ?? 0), opts.button ?? 'left');
  }

  /** Focuses `selector` with a click and inserts `text` as if typed (IME-style, one input event). */
  async type(selector, text) {
    await this.click(selector);
    await this.send('Input.insertText', { text });
  }

  /** Presses a named key (Enter, Escape, Tab or a single character) with optional modifiers (['ctrl','shift']). */
  async key(name, modifiers = []) {
    const mod = modifiers.reduce((m, k) => m | (MODIFIER_BITS[k] ?? 0), 0);
    const def = KEYS[name] ?? { key: name, code: `Key${name.toUpperCase()}`, windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0), text: name };
    const text = mod & (MODIFIER_BITS.ctrl | MODIFIER_BITS.alt | MODIFIER_BITS.meta) ? undefined : def.text;
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', modifiers: mod, ...def, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: mod, ...def, text: undefined });
  }

  close() {
    this.#ws.close();
  }
}
