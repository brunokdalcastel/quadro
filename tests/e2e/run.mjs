// End-to-end test of the packaged app (dist/win-unpacked) driven over CDP, with fake agent CLIs.
// Scenarios: window + canvas, terminal echo, fake Claude reply, permission approval, "Mudanças" tab (edit + revert), palette/search, timeline,
// window restart with the daemon kept alive, slash menu, lean context switch, context meter, connectors (settings + approval), and daemon.shutdown leaving nothing behind. Only processes this script started are killed.
// Usage: npm run test:e2e   (needs `npm run package` first; QUADRO_EXE overrides the app path)
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { connect } from './cdp.mjs';

const root = resolve(import.meta.dirname, '..', '..');
const source = process.env.QUADRO_EXE ?? join(root, 'dist', 'win-unpacked', 'Quadro.exe');
if (!existsSync(source)) throw new Error('dist/win-unpacked/Quadro.exe not found: run npm run package first');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** QUADRO_E2E_SHOTS=<dir> saves a PNG of some scenarios there (for a visual check; off by default). */
const shotsDir = process.env.QUADRO_E2E_SHOTS;
async function shot(name) {
  if (!shotsDir) return;
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(r.data, 'base64'));
}
const results = [];
const check = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
  return ok;
};
/** Runs one scenario; a throw is a FAIL with the message, and later scenarios still run when possible. */
async function scenario(name, fn) {
  const started = Date.now();
  try {
    const extra = await fn();
    return check(name, true, `${Date.now() - started} ms${extra ? ` · ${extra}` : ''}`);
  } catch (e) {
    return check(name, false, e instanceof Error ? e.message : String(e));
  }
}

// Same reason as the smoke test: run a COPY outside the repo so the repo's node_modules cannot hide a
// dependency missing from the package.
const copyDir = mkdtempSync(join(tmpdir(), 'quadro-e2e-pkg-'));
cpSync(join(source, '..'), copyDir, { recursive: true });
const exe = join(copyDir, 'Quadro.exe');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-e2e-data-'));
const userData = mkdtempSync(join(tmpdir(), 'quadro-e2e-ud-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-e2e-proj-'));
const cleanup = [copyDir, dataDir, userData, projectDir];
// A known window size so the panes created below fit on screen.
writeFileSync(join(userData, 'window-state.json'), JSON.stringify({ x: 20, y: 20, width: 1700, height: 1000, maximized: false }));

/** Every process started by this run: the app instances and what we learn from daemon.json/process listing. */
const ours = new Set();

function freePort() {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

/** Win32 processes as {pid, ppid, path}. */
function processes() {
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 32 << 20 },
  );
  return JSON.parse(out).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, path: p.ExecutablePath ?? '', cmd: p.CommandLine ?? '' }));
}

/** Processes running from the copied package plus all descendants of `roots`. */
function ourProcesses(roots) {
  const list = processes();
  const prefix = copyDir.toLowerCase();
  const found = new Set(list.filter((p) => p.path.toLowerCase().startsWith(prefix)).map((p) => p.pid));
  for (const r of roots) if (list.some((p) => p.pid === r)) found.add(r);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of list) if (!found.has(p.pid) && found.has(p.ppid)) { found.add(p.pid); grew = true; }
  }
  return found;
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

/**
 * Ends the app as a crash would. On Windows its Chromium children (GPU, utility, renderer) can outlive the main
 * process, and a dying main can even start a new GPU process: repeat until no Electron process of the copied
 * package is left. The daemon runs on node.exe, so it is never touched.
 */
async function killApp(pid) {
  const electron = () => processes().filter((p) => p.pid === pid || (p.path.toLowerCase() === exe.toLowerCase() && p.cmd.includes('--type=')));
  const end = Date.now() + 15_000;
  for (let left = electron(); left.length > 0 && Date.now() < end; left = electron()) {
    for (const p of left) {
      try { process.kill(p.pid); } catch { /* already gone */ }
    }
    await sleep(300);
  }
}

async function launch() {
  const port = await freePort();
  const env = { ...process.env, QUADRO_DATA_DIR: dataDir, QUADRO_TEST_AGENT_SCRIPTS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  // The window is usually behind other windows while the suite runs: without these, Chromium throttles an occluded
  // or background renderer and the UI stalls for many seconds.
  const noThrottle = ['--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'];
  const app = spawn(exe, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, ...noThrottle], { env, stdio: 'ignore' });
  ours.add(app.pid);
  const cdp = await connect(port, 40_000);
  return { app, cdp };
}

async function waitDaemon(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const j = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8'));
      if (j.port) return j;
    } catch { /* not yet */ }
    await sleep(100);
  }
  throw new Error(`no daemon.json after ${timeoutMs} ms`);
}

/** JSON-RPC over the daemon's /ui socket (the same protocol the window uses through main). */
async function daemonClient(info) {
  const token = readFileSync(join(dataDir, 'token'), 'utf8').trim();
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
  const call = (method, params) =>
    new Promise((ok, no) => {
      const n = ++id;
      const timer = setTimeout(() => no(new Error(`${method} timed out`)), 15_000);
      waiting.set(n, (f) => {
        clearTimeout(timer);
        waiting.delete(n);
        if (f.ok === false) no(new Error(`${method}: ${JSON.stringify(f.error)}`));
        else ok(f.result);
      });
      ws.send(JSON.stringify({ t: 'req', id: n, method, params }));
    });
  return { call, close: () => ws.close() };
}

/** A point on the canvas background (not over a pane), searched on a grid from the top-left. */
const backgroundPoint = (preferX) => `(() => {
  const c = document.querySelector('[data-testid="canvas"]'); if (!c) return null;
  const r = c.getBoundingClientRect();
  for (let x = r.left + ${preferX}; x < r.right - 40; x += 40)
    for (let y = r.top + 40; y < r.bottom - 40; y += 40) {
      const el = document.elementFromPoint(x, y);
      if (el === c || el?.classList.contains('world')) return { x, y };
    }
  return null;
})()`;

const transcriptText = `[...document.querySelectorAll('.pane-agent [data-testid="transcript-item"]')].map((e) => e.textContent).join('\\n')`;
const terminalRows = `[...document.querySelectorAll('.pane-terminal .xterm-rows > div')].map((e) => e.textContent.trim())`;

let cdp;
let rpc;
let daemonInfo;
let daemonGone = false;
try {
  let run = await launch();
  cdp = run.cdp;

  await scenario('1. a janela abre e o canvas renderiza', async () => {
    daemonInfo = await waitDaemon(30_000);
    ours.add(daemonInfo.pid);
    rpc = await daemonClient(daemonInfo);
    // fake CLIs: accepted only because this daemon was started with QUADRO_TEST_AGENT_SCRIPTS=1
    for (const [kind, file] of [['claude', 'fake-claude.mjs'], ['codex', 'fake-codex.mjs'], ['agy', 'fake-agy.mjs']]) {
      await rpc.call('clis.setPath', { kind, path: join(root, 'tests', 'fakes', file) });
    }
    await rpc.call('projects.open', { path: projectDir });
    await cdp.waitFor(`!!document.querySelector('[data-testid="canvas"]')`, 20_000, 'canvas');
    return `daemon pid ${daemonInfo.pid}`;
  });

  await scenario('2. terminal: echo quadro-e2e aparece na saída', async () => {
    const p = await cdp.waitFor(backgroundPoint(40), 10_000, 'canvas background');
    await cdp.clickAt(p.x, p.y, 'right');
    await cdp.click('[data-testid="ctx-new-terminal"]');
    await cdp.waitFor(`${terminalRows}.some((t) => t.length > 0)`, 20_000, 'shell prompt');
    await cdp.click('.pane-terminal [data-testid="terminal-body"]');
    await cdp.send('Input.insertText', { text: 'echo quadro-e2e' });
    await cdp.key('Enter');
    await cdp.waitFor(`${terminalRows}.some((t) => t === 'quadro-e2e')`, 15_000, 'echo output row');
  });

  await scenario('3. agente Claude (falso) responde a uma mensagem', async () => {
    const p = await cdp.waitFor(backgroundPoint(720), 10_000, 'canvas background right of the terminal');
    await cdp.clickAt(p.x, p.y, 'right');
    await cdp.click('[data-testid="ctx-new-agent"]');
    // the project folder is not a git repository: isolating in a worktree is not offered
    await cdp.waitFor(`document.querySelector('[data-testid="new-agent-isolate"]')?.disabled === true && document.querySelector('[data-testid="new-agent-isolate"]').closest('label').title.includes('não é um repositório')`, 10_000, 'isolate checkbox disabled');
    await cdp.click('[data-testid="new-agent-create"]');
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 20_000, 'agent composer enabled');
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'oi');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`${transcriptText}.includes('Oi, tudo bem?')`, 20_000, 'fake reply in the transcript');
  });

  await scenario('4. pedido de permissão: Permitir e o turno termina', async () => {
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 20_000, 'composer enabled after turn 1');
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'roda um comando [fake:tool]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.click('.pane-agent [data-testid="approval-allow"]');
    await cdp.waitFor(`${transcriptText}.includes('Done, it ran.')`, 20_000, 'turn finished after approval');
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 10_000, 'composer enabled after turn 2');
  });

  await scenario('5. aba Mudanças: o turno edita arquivos, a aba lista e Reverter volta o arquivo', async () => {
    // The project becomes a git repository now (scenario 3 needed it not to be one).
    const g = (...args) => execFileSync('git', args, { cwd: projectDir, windowsHide: true, stdio: 'pipe' });
    g('init', '-q');
    g('config', 'user.email', 'e2e@example.invalid');
    g('config', 'user.name', 'e2e');
    g('config', 'core.autocrlf', 'false');
    writeFileSync(join(projectDir, 'base.txt'), 'original\n');
    g('add', 'base.txt');
    g('commit', '-q', '-m', 'base');
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'edita [fake:edit]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`${transcriptText}.includes('Edited files.')`, 20_000, 'edit turn finished');
    await cdp.waitFor(`document.querySelector('.pane-agent [data-testid="tab-changes"]')?.textContent.includes('(2)')`, 10_000, 'tab "Mudanças (2)"');
    await cdp.click('.pane-agent [data-testid="tab-changes"]');
    await cdp.waitFor(`document.querySelectorAll('.pane-agent [data-testid="changes-file"]').length === 2 && !!document.querySelector('.pane-agent [data-testid="changes-shared"]')`, 10_000, 'two files + shared-folder notice');
    await cdp.waitFor(`[...document.querySelectorAll('.pane-agent .diff-add')].some((e) => e.textContent.includes('changed by the fake agent'))`, 10_000, 'diff of base.txt');
    await cdp.click('.pane-agent [data-testid="changes-revert"]');
    await cdp.click('[data-testid="revert-confirm-yes"]');
    await cdp.waitFor(`document.querySelectorAll('.pane-agent [data-testid="changes-file"]').length === 1`, 10_000, 'one file left after revert');
    if (readFileSync(join(projectDir, 'base.txt'), 'utf8') !== 'original\n') throw new Error('base.txt was not restored');
    await cdp.click('.pane-agent .ag-tabs button');
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 10_000, 'composer enabled after the edit turn');
  });

  await scenario('6. paleta e busca: Ctrl+K vai ao painel pelo número, Ctrl+Shift+F acha a resposta do fake, Ctrl+F conta 3', async () => {
    // Two more replies with the same word, so the pane holds 3 occurrences of "tudo" for Ctrl+F.
    for (let i = 0; i < 2; i++) {
      await cdp.type('.pane-agent [data-testid="composer-input"]', `oi de novo ${i}`);
      await cdp.click('.pane-agent [data-testid="composer-send"]');
      await cdp.waitFor(`document.querySelectorAll('.pane-agent [data-testid="transcript-item"]').length > 0 && ${transcriptText}.split('Oi, tudo bem?').length === ${i + 3}`, 20_000, `reply ${i + 2}`);
      await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 10_000, 'composer enabled');
    }
    // In the terminal, Ctrl+K stays with the shell and Ctrl+Shift+K opens the palette.
    await cdp.click('.pane-terminal [data-testid="terminal-body"]');
    await cdp.key('k', ['ctrl']);
    await sleep(300);
    if (await cdp.evaluate(`!!document.querySelector('[data-testid="palette"]')`)) throw new Error('Ctrl+K opened the palette inside the terminal');
    await cdp.key('K', ['ctrl', 'shift']);
    await cdp.waitFor(`!!document.querySelector('[data-testid="palette"]')`, 5_000, 'palette by Ctrl+Shift+K');
    await cdp.key('Escape');
    await cdp.waitFor(`!document.querySelector('[data-testid="palette"]')`, 5_000, 'palette closed by Esc');
    // Ctrl+K from the canvas, the agent's number and Enter: the agent gets the focus.
    const num = await cdp.evaluate(`document.querySelector('.pane-agent')?.dataset.number ?? null`);
    if (!num) throw new Error('agent pane has no data-number');
    const bg = await cdp.waitFor(backgroundPoint(40), 10_000, 'canvas background');
    await cdp.clickAt(bg.x, bg.y);
    await cdp.key('k', ['ctrl']);
    await cdp.type('[data-testid="palette-input"]', num);
    await cdp.waitFor(`document.querySelector('[data-testid="palette-item"][aria-selected="true"]')?.textContent.includes('#${num} ')`, 5_000, 'pane first in the palette');
    await cdp.key('Enter');
    await cdp.waitFor(`document.querySelector('.pane-agent')?.classList.contains('focused') && !document.querySelector('[data-testid="palette"]')`, 5_000, 'agent focused');
    // Project search finds the fake's reply and opens the pane on that item.
    await cdp.key('F', ['ctrl', 'shift']);
    await cdp.type('[data-testid="global-search-input"]', 'tudo bem');
    await cdp.waitFor(`document.querySelectorAll('[data-testid="global-search-hit"]').length >= 3 && [...document.querySelectorAll('[data-testid="global-search-hit"] mark')].some((m) => m.textContent.toLowerCase() === 'tudo')`, 10_000, 'search hits with marks');
    // The oldest reply (last hit of the pane's group): the pane must flash that exact row.
    const seq = await cdp.evaluate(`document.querySelector('[data-testid="global-search-hit"]:last-child')?.dataset.seq ?? null`);
    if (!seq) throw new Error('the hit has no seq');
    await cdp.click('[data-testid="global-search-hit"]:last-child');
    await cdp.waitFor(`!document.querySelector('[data-testid="global-search"]') && document.querySelector('.pane-agent .ag-row.ag-flash')?.dataset.seq === '${seq}'`, 10_000, `pane opened on item seq ${seq}`);
    // Ctrl+F inside the focused pane: 3 occurrences, Enter walks them.
    await cdp.key('f', ['ctrl']);
    await cdp.type('[data-testid="find-input"]', 'tudo');
    await cdp.waitFor(`document.querySelector('[data-testid="find-count"]')?.textContent === '1 de 3'`, 5_000, '"1 de 3"');
    await cdp.key('Enter');
    await cdp.waitFor(`document.querySelector('[data-testid="find-count"]')?.textContent === '2 de 3'`, 5_000, '"2 de 3"');
    await cdp.key('Enter');
    await cdp.key('Enter');
    await cdp.waitFor(`document.querySelector('[data-testid="find-count"]')?.textContent === '1 de 3'`, 5_000, 'wraps to "1 de 3"');
    const painted = await cdp.evaluate(`CSS.highlights?.get('quadro-find')?.size ?? -1`);
    if (painted !== 3) throw new Error(`expected 3 painted ranges, got ${painted}`);
    await cdp.key('Escape');
    await cdp.waitFor(`!document.querySelector('[data-testid="find-bar"]')`, 5_000, 'find bar closed');
    return `pane #${num}`;
  });

  await scenario('7. linha do tempo: lista os turnos, insere um turno novo ao vivo, filtra por tipo e o clique foca o painel', async () => {
    await cdp.click('[data-testid="tab-timeline"]');
    const rows = `[...document.querySelectorAll('[data-testid="timeline-row"]')]`;
    await cdp.waitFor(`${rows}.some((r) => r.dataset.kind === 'turn.completed') && ${rows}.some((r) => r.dataset.kind === 'approval.requested') && ${rows}.some((r) => r.dataset.kind === 'pane.created')`, 10_000, 'turns, approval and pane rows');
    const before = await cdp.evaluate(`${rows}.filter((r) => r.dataset.kind === 'turn.completed').length`);
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'mais um turno');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`${rows}.filter((r) => r.dataset.kind === 'turn.completed').length === ${before + 1} && ${rows}[0]?.dataset.kind === 'turn.completed'`, 20_000, 'new turn on top, live');
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 10_000, 'composer enabled');
    // the "Aprovações" chip leaves only approval rows
    await cdp.evaluate(`[...document.querySelectorAll('.tl-chip')].find((b) => b.textContent === 'Aprovações').click()`);
    await cdp.waitFor(`${rows}.length > 0 && ${rows}.every((r) => r.dataset.kind.startsWith('approval.'))`, 10_000, 'only approvals');
    await cdp.evaluate(`document.querySelector('.tl-clear').click()`);
    await cdp.waitFor(`${rows}.some((r) => r.dataset.kind === 'pane.created')`, 10_000, 'filters cleared');
    // a click on the agent's row focuses its pane
    const bg = await cdp.waitFor(backgroundPoint(40), 10_000, 'canvas background');
    await cdp.clickAt(bg.x, bg.y);
    await cdp.evaluate(`${rows}.find((r) => r.dataset.kind === 'turn.completed').click()`);
    await cdp.waitFor(`document.querySelector('.pane-agent')?.classList.contains('focused')`, 5_000, 'agent focused by the timeline');
    await shot('timeline');
    await cdp.evaluate(`[...document.querySelectorAll('.tl-chip')].find((b) => b.textContent === 'Turnos').click()`);
    await sleep(300);
    await shot('timeline-turns');
    await cdp.evaluate(`document.querySelector('.tl-clear').click()`);
    const n = await cdp.evaluate(`${rows}.length`);
    await cdp.evaluate(`document.querySelector('.ex-tab').click()`);
    return `${n} linhas`;
  });

  await scenario('8. a conversa continua no fim quando o campo de mensagem cresce e quando chega resposta', async () => {
    const list = `document.querySelector('.pane-agent .ag-list')`;
    const gap = `(() => { const l = ${list}; return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight); })()`;
    // enough replies for the list to scroll
    for (let i = 0; i < 4; i++) {
      await cdp.type('.pane-agent [data-testid="composer-input"]', `enche a lista ${i}`);
      await cdp.click('.pane-agent [data-testid="composer-send"]');
      await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])') && ${list}.scrollHeight > ${list}.clientHeight + 200`, 20_000, `reply ${i}`).catch(() => undefined);
      await sleep(300);
    }
    if (!(await cdp.evaluate(`${list}.scrollHeight > ${list}.clientHeight`))) throw new Error('the list does not scroll');
    await cdp.waitFor(`${gap} <= 2`, 5_000, 'at the bottom after the replies');
    // a draft of many lines makes the composer taller and the list shorter
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'linha 1');
    for (let i = 2; i <= 8; i++) {
      await cdp.key('Enter', ['shift']);
      await cdp.send('Input.insertText', { text: `linha ${i}` });
    }
    await sleep(400);
    // paste an image: the attachment strip above the composer makes the list shorter (the reported case)
    await cdp.evaluate(`new Promise((ok) => { const c = document.createElement('canvas'); c.width = c.height = 32; c.getContext('2d').fillRect(0, 0, 32, 32); c.toBlob((b) => { const dt = new DataTransfer(); dt.items.add(new File([b], 'e2e.png', { type: 'image/png' })); document.querySelector('.pane-agent [data-testid="composer-input"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); ok(); }, 'image/png'); })`);
    await cdp.waitFor(`!!document.querySelector('.pane-agent .ag-attach-item')`, 5_000, 'attachment strip');
    await sleep(400);
    const after = await cdp.evaluate(gap);
    if (after > 2) throw new Error(`list stopped ${after}px above the end when the composer grew`);
    // clear the draft (the composer shrinks back) and send: the reply ends at the bottom too
    await cdp.evaluate(`(() => { const t = document.querySelector('.pane-agent [data-testid="composer-input"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'ultima');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 20_000, 'last reply');
    await sleep(400);
    const end = await cdp.evaluate(gap);
    if (end > 2) throw new Error(`list stopped ${end}px above the end after the reply`);
    return `gap ${after}px / ${end}px`;
  });

  await scenario('9. fecha e reabre a janela: o daemon continua, painéis e transcript voltam', async () => {
    cdp.close();
    // Ends the app (main process) as a crash would; the daemon is detached and must survive it.
    await killApp(run.app.pid);
    // The profile lockfile goes away once every process of the old instance is gone; a new one started before
    // that loses the single-instance lock and quits.
    const unlock = Date.now() + 15_000;
    while (existsSync(join(userData, 'lockfile')) && Date.now() < unlock) await sleep(200);
    await sleep(500);
    if (!alive(daemonInfo.pid)) throw new Error('the daemon died with the window');
    run = await launch();
    cdp = run.cdp;
    const again = await waitDaemon(5_000);
    if (again.pid !== daemonInfo.pid) throw new Error(`a new daemon started (pid ${again.pid})`);
    await cdp.waitFor(`!!document.querySelector('.pane-terminal') && !!document.querySelector('.pane-agent')`, 20_000, 'both panes back');
    await cdp.waitFor(`${transcriptText}.includes('Oi, tudo bem?') && ${transcriptText}.includes('Done, it ran.')`, 20_000, 'transcript back');
    return `same daemon pid ${daemonInfo.pid}`;
  });

  await scenario('10. limpar conversa: o painel fica vazio, a sessão vai para o histórico e o agente responde de novo', async () => {
    const projectId = (await rpc.call('projects.list', {}))[0].id;
    const before = (await rpc.call('agent.sessions', { projectId })).length;
    await cdp.click('.pane-agent [data-testid="clear-conversation"]');
    await cdp.click('[data-testid="clear-confirm-yes"]');
    await cdp.waitFor(`document.querySelectorAll('.pane-agent [data-testid="transcript-item"]').length === 0`, 15_000, 'empty transcript');
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="composer-input"]:not([disabled])')`, 20_000, 'fresh agent ready');
    const after = (await rpc.call('agent.sessions', { projectId })).length;
    if (after !== before + 1) throw new Error(`sessions ${before} -> ${after}`);
    await cdp.type('.pane-agent [data-testid="composer-input"]', 'oi');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`${transcriptText}.includes('Oi, tudo bem?') && !${transcriptText}.includes('Done, it ran.')`, 20_000, 'reply in the new conversation only');
    return `sessões ${before} -> ${after}`;
  });

  await scenario('11. menu de comandos: / abre a lista do CLI, filtra, Enter insere e Esc fecha', async () => {
    const input = '.pane-agent [data-testid="composer-input"]';
    const menu = `document.querySelector('.pane-agent [data-testid="slash-menu"]')`;
    const options = `[...(${menu}?.querySelectorAll('[role="option"] .ag-slash-name') ?? [])].map((e) => e.textContent)`;
    const clear = `(() => { const t = document.querySelector('${input}'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`;
    await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])')`, 20_000, 'composer enabled');
    await cdp.evaluate(clear);
    await cdp.type(input, '/');
    await cdp.waitFor(`${options}.join(',') === '/fake-skill,/review'`, 10_000, 'menu with the fake CLI commands (terminal-only left out)');
    await shot('slash-menu');
    await cdp.send('Input.insertText', { text: 'rev' });
    await cdp.waitFor(`${options}.join(',') === '/review'`, 5_000, 'menu filtered to /review');
    if (!(await cdp.evaluate(`${menu}.textContent.includes('Revisa um PR')`))) throw new Error('description missing');
    await cdp.key('Enter');
    await cdp.waitFor(`document.querySelector('${input}').value === '/review ' && !${menu}`, 5_000, 'Enter inserted the command and closed the menu');
    await cdp.evaluate(clear);
    await cdp.type(input, '/');
    await cdp.waitFor(`!!${menu}`, 5_000, 'menu reopened');
    await cdp.key('Escape');
    await cdp.waitFor(`!${menu} && document.querySelector('${input}').value === '/'`, 5_000, 'Esc closed the menu and kept the draft');
    await cdp.evaluate(clear);
  });

  await scenario('12. contexto enxuto: o seletor do rodapé reinicia o agente, o chip aparece e o CLI recebe os argumentos', async () => {
    const input = '.pane-agent [data-testid="composer-input"]';
    const select = '.pane-agent [data-testid="context-select"]';
    const choose = (v) => `(() => { const s = document.querySelector('${select}'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '${v}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
    const ask = async (expect) => {
      await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])') && !document.querySelector('${select}').disabled`, 20_000, 'agent idle');
      await cdp.type(input, 'qual contexto? [fake:args]');
      await cdp.click('.pane-agent [data-testid="composer-send"]');
      await cdp.waitFor(`(${transcriptText}.match(/Contexto do fake: \\w+/g) ?? []).at(-1) === 'Contexto do fake: ${expect}'`, 20_000, `fake reports ${expect}`);
    };
    if (await cdp.evaluate(`document.querySelector('${select}').value !== 'full' || !!document.querySelector('.pane-agent [data-testid="lean-chip"]')`)) throw new Error('a solo pane should start full, without the chip');
    await ask('completo');
    await cdp.evaluate(choose('lean'));
    await cdp.waitFor(`!!document.querySelector('.pane-agent [data-testid="lean-chip"]')`, 15_000, 'lean chip');
    await ask('enxuto');
    await cdp.evaluate(`(() => { const t = document.querySelector('${input}'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.type(input, '/');
    await cdp.waitFor(`document.querySelector('.pane-agent [data-testid="slash-note"]')?.textContent.includes('Painel enxuto') && !document.querySelector('.pane-agent [data-testid="slash-menu"]')`, 5_000, 'lean note instead of the commands');
    await shot('lean-context');
    await cdp.key('Escape');
    await cdp.waitFor(`!document.querySelector('.pane-agent [data-testid="slash-note"]')`, 5_000, 'Esc closed the note');
    await cdp.evaluate(`(() => { const t = document.querySelector('${input}'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.evaluate(choose('full'));
    await cdp.waitFor(`!document.querySelector('.pane-agent [data-testid="lean-chip"]')`, 15_000, 'chip gone');
  });

  await scenario('13. medidor de contexto: o evento do CLI muda o cabeçalho, a dica aparece uma vez e Limpar conversa zera', async () => {
    const input = '.pane-agent [data-testid="composer-input"]';
    const meter = `document.querySelector('.pane-agent [data-testid="context-meter"]')`;
    const hint = `document.querySelector('.pane-agent [data-testid="context-hint"]')`;
    await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])')`, 20_000, 'agent idle');
    await cdp.type(input, 'encha o contexto [fake:context]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`${meter}?.textContent === 'Contexto 75%' && ${meter}.dataset.level === 'warn'`, 20_000, 'meter at 75% (amber)');
    if (!(await cdp.evaluate(`${meter}.title.includes('150.000 / 200.000')`))) throw new Error('meter title without used / size');
    await cdp.waitFor(`${hint}?.textContent.includes('Limpar conversa libera espaço')`, 5_000, 'hint shown');
    await shot('context-meter');
    await cdp.click('.pane-agent [data-testid="context-hint-close"]');
    await cdp.waitFor(`!${hint}`, 5_000, 'hint closed');
    await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])')`, 20_000, 'agent idle again');
    await cdp.type(input, 'de novo [fake:context]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`(${transcriptText}.match(/Contexto cheio\./g) ?? []).length === 2`, 20_000, 'second reply');
    if (await cdp.evaluate(`!!${hint}`)) throw new Error('hint came back in the same conversation');
    await cdp.click('.pane-agent [data-testid="clear-conversation"]');
    await cdp.click('[data-testid="clear-confirm-yes"]');
    await cdp.waitFor(`!${meter} && !${hint}`, 15_000, 'meter gone after clearing');
    await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])')`, 20_000, 'fresh agent ready');
    await cdp.type(input, 'outra conversa [fake:context]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`${meter}?.textContent === 'Contexto 75%' && !!${hint}`, 20_000, 'new conversation: meter and hint again');
  });

  await scenario('14. conectores: cadastrar à mão, Testar, ligar no projeto; o agente chama, Sempre liberar e a 2ª chamada passa direto', async () => {
    const input = '.pane-agent [data-testid="composer-input"]';
    const projectId = (await rpc.call('projects.list', {}))[0].id;
    // Settings → Conectores
    await cdp.click('.titlebar [title^="Configurações"]');
    await cdp.waitFor(`!!document.querySelector('.settings')`, 5_000, 'settings open');
    await cdp.evaluate(`[...document.querySelectorAll('.set-nav-item')].find((b) => b.textContent.includes('Conectores')).click()`);
    await cdp.waitFor(`!!document.querySelector('[data-testid="connectors-section"]')`, 5_000, 'connectors section');
    // The list replaces "Carregando…" and moves the button: click only after it settled (clicks are by position).
    await cdp.waitFor(`document.querySelector('[data-testid="connectors-section"]').textContent.includes('Nenhum conector ainda')`, 5_000, 'connector list loaded');
    // a new connector by hand: the fake MCP server on this Node
    await cdp.click('[data-testid="connectors-new"]');
    await cdp.type('[data-testid="cf-name"]', 'fake');
    await cdp.type('[data-testid="cf-command"]', process.execPath);
    await cdp.type('[data-testid="cf-args"]', join(root, 'tests', 'fixtures', 'fake-mcp-server.mjs'));
    await cdp.waitFor(`document.querySelector('[data-testid="cf-preview"]')?.textContent.includes('fake-mcp-server.mjs')`, 5_000, 'command preview');
    await cdp.click('[data-testid="cf-save"]');
    const row = `document.querySelector('[data-testid="connector-row"][data-name="fake"]')`;
    await cdp.waitFor(`!!${row}`, 10_000, 'connector in the list');
    // Testar: starts apart from the project, lists the 6 tools and stops
    await cdp.click('[data-testid="connector-row"][data-name="fake"] [data-testid="connector-test"]');
    await cdp.waitFor(`${row}.querySelector('[data-testid="connector-test-result"]')?.textContent.includes('6 ferramentas')`, 60_000, 'test result with 6 tools');
    await cdp.waitFor(`${row}.dataset.state === 'stopped'`, 10_000, 'stopped after the test');
    await cdp.click('[data-testid="connector-row"][data-name="fake"] [data-testid="connector-tools"]');
    await cdp.waitFor(`${row}.querySelectorAll('[data-testid="tool-policy"]').length === 6`, 5_000, 'tool policies table');
    await cdp.click('[data-testid="connector-row"][data-name="fake"] [data-testid="connector-in-project"]');
    await cdp.waitFor(`${row}.querySelector('[data-testid="connector-in-project"]').checked`, 5_000, 'enabled in the project');
    const listed = await rpc.call('connectors.list', { projectId });
    if (!listed.some((c) => c.name === 'fake' && c.inProject)) throw new Error('connectors.list does not show it in the project');
    await shot('connectors');
    await cdp.key('Escape');
    await cdp.waitFor(`!document.querySelector('.settings')`, 5_000, 'settings closed');
    // the agent calls write_thing (no readOnlyHint): approval with "Sempre liberar"
    await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])')`, 20_000, 'agent idle');
    await cdp.type(input, 'usa o conector [fake:connector]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.click('.pane-agent [data-testid="approval-allow-always"]');
    await cdp.waitFor(`${transcriptText}.includes('Conector respondeu: wrote e2e')`, 60_000, 'reply after the approval');
    const policy = (await rpc.call('connectors.list', {})).find((c) => c.name === 'fake')?.toolPolicies?.write_thing;
    if (policy?.policy !== 'allow' || !policy.explicit) throw new Error(`write_thing policy ${JSON.stringify(policy)}`);
    // second call: no question
    await cdp.waitFor(`!!document.querySelector('${input}:not([disabled])')`, 20_000, 'agent idle again');
    await cdp.type(input, 'de novo [fake:connector]');
    await cdp.click('.pane-agent [data-testid="composer-send"]');
    await cdp.waitFor(`(${transcriptText}.match(/Conector respondeu: wrote e2e/g) ?? []).length === 2`, 30_000, 'second reply without approval');
    if (await cdp.evaluate(`!!document.querySelector('.pane-agent [data-testid="approval-allow-always"]')`)) throw new Error('the second call asked again');
    const state = (await rpc.call('connectors.list', {})).find((c) => c.name === 'fake')?.state;
    return `servidor ${state} após as chamadas`;
  });

  await scenario('15. daemon.shutdown e nenhum processo do e2e fica vivo', async () => {
    // Daemon children now: the shell of the terminal and the fake agent, besides the app and the daemon.
    const before = ourProcesses([...ours]);
    for (const pid of before) ours.add(pid);
    // Same order as the tray's "Encerrar tudo": the app goes away right after asking for the shutdown. A window
    // left open would see the daemon drop and start a new one (that is its reconnect path), so it goes first.
    cdp.close();
    await killApp(run.app.pid);
    try { await rpc.call('daemon.shutdown', {}); } catch { /* the socket may close before answering */ }
    rpc.close();
    rpc = undefined;
    const end = Date.now() + 10_000;
    while (alive(daemonInfo.pid) && Date.now() < end) await sleep(200);
    if (alive(daemonInfo.pid)) throw new Error('daemon still alive 10 s after daemon.shutdown');
    daemonGone = true;
    // Electron's helper processes (GPU, crashpad, utility) can take a few seconds to notice the main one is gone.
    const started = Date.now();
    let left = [];
    while (Date.now() - started < 15_000) {
      left = [...new Set([...ourProcesses([]), ...[...before].filter(alive)])];
      if (left.length === 0) break;
      await sleep(250);
    }
    if (left.length > 0) {
      const names = processes().filter((p) => left.includes(p.pid)).map((p) => `${p.pid} (parent ${p.ppid}) ${p.cmd || p.path || '?'}`);
      throw new Error(`still alive after 15 s: ${names.join('; ') || left.join(', ')}`);
    }
    return `${before.size} processes checked, all gone in ${Date.now() - started} ms`;
  });
} catch (e) {
  check('e2e run', false, String(e));
} finally {
  try { cdp?.close(); } catch { /* closed */ }
  if (rpc && !daemonGone) {
    try { await rpc.call('daemon.shutdown', {}); } catch { /* gone */ }
    rpc.close();
  }
  // Only what this run started: the app instances, the daemon and anything running from the copied package.
  let pids = [...ours];
  try { pids = [...new Set([...pids, ...ourProcesses([...ours])])]; } catch { /* listing failed: use what we have */ }
  for (const pid of pids) if (alive(pid)) spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(1500);
  for (const dir of cleanup) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch (e) { console.warn(`could not remove ${dir}: ${e.code ?? e}`); }
  }
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
