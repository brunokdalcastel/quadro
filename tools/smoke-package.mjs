// Smoke test for the packaged app (dist/win-unpacked/Quadro.exe), using an isolated data dir.
// Checks: the app launches with no Node in PATH, the daemon runs on the embedded resources/node/node.exe,
// node-pty loads (a real PTY opens), the daemon's MCP entry exists, "Encerrar tudo" (daemon.shutdown) leaves
// nothing running, and a copy with one changed byte in resources/node never starts a daemon.
// Usage: node tools/smoke-package.mjs
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import WebSocket from 'ws';

const root = resolve(import.meta.dirname, '..');
const source = process.env.QUADRO_EXE ?? join(root, 'dist', 'win-unpacked', 'Quadro.exe');
if (!existsSync(source)) throw new Error('dist/win-unpacked/Quadro.exe not found: run npm run package first');
// Run a COPY outside the repo: inside it, Node would find the repo's node_modules by walking up and hide
// missing dependencies in the package (this already hid a missing `ws` once).
const copyDir = mkdtempSync(join(tmpdir(), 'quadro-pkg-'));
cpSync(join(source, '..'), copyDir, { recursive: true });
const exe = join(copyDir, 'Quadro.exe');
const res = join(copyDir, 'resources');
const embeddedNode = join(res, 'node', 'node.exe');

const results = [];
const check = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanup = [copyDir];
const apps = [];

// PATH without any folder that has node.exe: proves the packaged app never needs a system Node.
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
const noNodePath = (process.env[pathKey] ?? '').split(delimiter).filter((d) => d && !existsSync(join(d, 'node.exe'))).join(delimiter);

function launch(exePath) {
  const dataDir = mkdtempSync(join(tmpdir(), 'quadro-smoke-'));
  const userData = mkdtempSync(join(tmpdir(), 'quadro-ud-'));
  cleanup.push(dataDir, userData);
  const env = { ...process.env, QUADRO_DATA_DIR: dataDir };
  delete env[pathKey];
  env.PATH = noNodePath;
  const app = spawn(exePath, [`--user-data-dir=${userData}`], { env, stdio: 'ignore' });
  apps.push(app);
  return { app, dataDir, startedAt: Date.now() };
}

async function waitDaemon(dataDir, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const j = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8'));
      if (j.port) return j;
    } catch { /* not yet */ }
    await sleep(100);
  }
  return undefined;
}

const sameFile = (a, b) => typeof a === 'string' && resolve(a).toLowerCase() === resolve(b).toLowerCase();

try {
  // --- Scenario 1: intact package, no Node in PATH ---
  const run1 = launch(exe);
  const info = await waitDaemon(run1.dataDir, 30_000);
  check('app started the daemon (no Node in PATH)', Boolean(info), info ? `port ${info.port}, pid ${info.pid}, ${Date.now() - run1.startedAt} ms` : 'no daemon.json after 30 s');
  if (!info) throw new Error('daemon did not start');
  check('daemon runs on the embedded resources/node/node.exe', sameFile(info.execPath, embeddedNode), String(info.execPath));

  const token = readFileSync(join(run1.dataDir, 'token'), 'utf8').trim();
  const health = await fetch(`http://127.0.0.1:${info.port}/health`, { headers: { authorization: `Bearer ${token}` } });
  check('daemon /health answers', health.ok);

  const ws = await new Promise((ok, no) => {
    const w = new WebSocket(`ws://127.0.0.1:${info.port}/ui`, { headers: { authorization: `Bearer ${token}` } });
    w.once('open', () => ok(w));
    w.once('error', no);
  });
  let id = 0;
  const waiting = new Map();
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString());
    if (f.t === 'res') waiting.get(f.id)?.(f);
  });
  const call = (method, params) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ t: 'req', id: n, method, params })); });

  const projectDir = mkdtempSync(join(tmpdir(), 'quadro-smoke-proj-'));
  cleanup.push(projectDir);
  const project = (await call('projects.open', { path: projectDir })).result;
  const pane = await call('panes.create', { projectId: project.id, kind: 'terminal', rect: { x: 0, y: 0, w: 400, h: 300 }, config: { shell: 'powershell', cwd: projectDir } });
  const open = await call('term.open', { paneId: pane.result.id, cols: 80, rows: 24 });
  check('node-pty loads from resources/node and opens a PTY', open.ok === true, open.ok ? '' : JSON.stringify(open.error));

  check('MCP entry shipped (resources/node/mcp/index.mjs)', existsSync(join(res, 'node', 'mcp', 'index.mjs')));
  check('node-pty native module shipped', existsSync(join(res, 'node', 'node_modules', 'node-pty', 'build', 'Release', 'pty.node')) || existsSync(join(res, 'node', 'node_modules', 'node-pty', 'prebuilds', 'win32-x64', 'pty.node')));

  await call('daemon.shutdown', {});
  ws.close();
  await sleep(1500);
  let alive = true;
  try { process.kill(info.pid, 0); } catch { alive = false; }
  check('daemon.shutdown stops the daemon', !alive);
  spawn('taskkill', ['/PID', String(run1.app.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(1500);

  // --- Scenario 2: one changed byte in resources/node → no daemon ---
  const tamperedDir = mkdtempSync(join(tmpdir(), 'quadro-pkg-bad-'));
  cleanup.push(tamperedDir);
  cpSync(copyDir, tamperedDir, { recursive: true });
  const target = join(tamperedDir, 'resources', 'node', 'daemon', 'index.mjs');
  const bytes = readFileSync(target);
  bytes[bytes.length - 1] ^= 0x01;
  writeFileSync(target, bytes);
  const run2 = launch(join(tamperedDir, 'Quadro.exe'));
  const bad = await waitDaemon(run2.dataDir, 10_000);
  check('a changed byte in resources/node blocks the daemon', !bad, bad ? `daemon started, pid ${bad.pid}` : 'no daemon.json in 10 s');
  if (bad) { try { process.kill(bad.pid); } catch { /* gone */ } }
} catch (e) {
  check('smoke run', false, String(e));
} finally {
  // Only the processes this script started (taskkill /T also takes the error dialog of the tampered run).
  for (const app of apps) spawn('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(1500);
  // Windows can keep the copied app's files locked for a while after taskkill: retry, then leave it in %TEMP%
  for (const dir of cleanup) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch (e) { console.warn(`could not remove ${dir}: ${e.code ?? e}`); }
  }
}
process.exit(results.every(Boolean) ? 0 : 1);
