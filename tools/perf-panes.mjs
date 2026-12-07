// RNF5 measurement on the packaged app: 12 active terminal panes, synthetic pan + Ctrl+wheel zoom,
// frame times sampled with requestAnimationFrame over CDP. Uses an isolated data dir.
// Usage: node tools/perf-panes.mjs [seconds=8]
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';

const SECONDS = Number(process.argv[2] ?? 8);
const PORT = 9333;
const root = resolve(import.meta.dirname, '..');
const exe = join(root, 'dist', 'win-unpacked', 'Quadro.exe');
if (!existsSync(exe)) throw new Error('dist/win-unpacked/Quadro.exe not found: run npm run package first');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-perf-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-perf-proj-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const userData = mkdtempSync(join(tmpdir(), 'quadro-ud-'));
const app = spawn(exe, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${userData}`], { env: { ...process.env, QUADRO_DATA_DIR: dataDir }, stdio: 'ignore' });
let exitCode = 1;
try {
  let info;
  for (let i = 0; i < 60 && !info; i++) {
    await sleep(500);
    try { const j = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8')); if (j.port) info = j; } catch { /* wait */ }
  }
  if (!info) throw new Error('daemon did not start');
  const token = readFileSync(join(dataDir, 'token'), 'utf8').trim();
  const ws = await new Promise((ok, no) => {
    const w = new WebSocket(`ws://127.0.0.1:${info.port}/ui`, { headers: { authorization: `Bearer ${token}` } });
    w.once('open', () => ok(w)); w.once('error', no);
  });
  let id = 0; const waiting = new Map();
  ws.on('message', (d) => { const f = JSON.parse(d.toString()); if (f.t === 'res') waiting.get(f.id)?.(f); });
  const call = (method, params) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ t: 'req', id: n, method, params })); });

  const project = (await call('projects.open', { path: projectDir })).result;
  const noisy = "while ($true) { 1..5 | % { (Get-Date -Format o) + ' ' + ('x' * 60) }; Start-Sleep -Milliseconds 100 }\r";
  for (let i = 0; i < 12; i++) {
    const rect = { x: 20 + (i % 4) * 310, y: 20 + Math.floor(i / 4) * 230, w: 300, h: 220 };
    const pane = await call('panes.create', { projectId: project.id, kind: 'terminal', rect, config: { shell: 'powershell', cwd: projectDir } });
    await call('term.open', { paneId: pane.result.id, cols: 40, rows: 10 });
    await call('term.input', { paneId: pane.result.id, data: noisy });
  }
  ws.close();

  // Find the renderer page over CDP and reload it so the UI picks the project up.
  let page;
  for (let i = 0; i < 20 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'); } catch { /* wait */ }
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('no CDP page target');
  const cdp = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { cdp.once('open', ok); cdp.once('error', no); });
  let cid = 0; const cw = new Map();
  cdp.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.id) cw.get(m.id)?.(m); });
  const send = (method, params = {}) => new Promise((r) => { const n = ++cid; cw.set(n, r); cdp.send(JSON.stringify({ id: n, method, params })); });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  await send('Page.enable');
  await send('Page.reload');
  await sleep(4000);
  const mounted = await evalJs(`document.querySelectorAll('.xterm').length`);
  console.log(`xterm instances mounted: ${mounted}`);
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }); // keep rAF at full rate even if the window is not focused
  await sleep(2000);

  const result = await evalJs(`(async () => {
    const world = document.querySelector('.world');
    const el = world && world.parentElement;
    if (!el) return { error: 'canvas element not found' };
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const deltas = [];
    const end = performance.now() + ${SECONDS * 1000};
    let last = performance.now(), n = 0;
    await new Promise((done) => {
      const frame = (t) => {
        deltas.push(t - last); last = t; n++;
        // alternate: pan sweep for 2 s, zoom in/out for 2 s
        const phase = Math.floor((t / 2000) % 2);
        if (phase === 0) el.dispatchEvent(new WheelEvent('wheel', { deltaX: 0, deltaY: Math.sin(n / 20) * 14, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
        else el.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sin(n / 25) * 40, ctrlKey: true, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
        if (t < end) requestAnimationFrame(frame); else done();
      };
      requestAnimationFrame(frame);
    });
    const d = deltas.slice(2).sort((a, b) => a - b);
    const avg = d.reduce((s, x) => s + x, 0) / d.length;
    const pct = (p) => d[Math.min(d.length - 1, Math.floor(d.length * p))];
    return { frames: d.length, avgFps: 1000 / avg, p95FrameMs: pct(0.95), p99FrameMs: pct(0.99), worstFrameMs: d[d.length - 1], over50ms: d.filter((x) => x > 50).length };
  })()`);
  console.log(JSON.stringify(result, null, 2));
  cdp.close();
  exitCode = result && result.avgFps >= 55 ? 0 : 1;
  console.log(exitCode === 0 ? 'PASS  avg >= 55 fps' : 'FAIL  avg < 55 fps (or error)');
} catch (e) {
  console.error('perf run failed:', e);
} finally {
  spawn('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(1000);
  try {
    const info = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8'));
    spawn('taskkill', ['/PID', String(info.pid), '/T', '/F'], { stdio: 'ignore' });
    await sleep(1500);
  } catch { /* daemon gone */ }
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
}
process.exit(exitCode);
