import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

const root = resolve(import.meta.dirname, '..');
const entry = join(root, 'out', 'daemon', 'index.mjs');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-resume-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-resume-proj-'));
const env = { ...process.env, QUADRO_DATA_DIR: dataDir };

let child: ChildProcess | undefined;

function startDaemon(): Promise<number> {
  const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child = c;
  return new Promise((res, rej) => {
    let out = '';
    const timer = setTimeout(() => rej(new Error(`daemon did not start: ${out}`)), 15_000);
    c.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /ready on 127\.0\.0\.1:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        res(Number(m[1]));
      }
    });
    c.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    c.once('exit', (code) => rej(new Error(`daemon exited early (${code}): ${out}`)));
  });
}

/** Graceful stop through the RPC so the daemon closes its PTYs (no orphan shells holding the temp dir). */
async function stopDaemon(rpc?: Rpc): Promise<void> {
  const c = child;
  if (!c || c.exitCode !== null) return;
  const exited = new Promise((r) => c.once('exit', r));
  if (rpc) await rpc.call('daemon.shutdown', {});
  else c.kill();
  await exited;
}

interface Rpc {
  call(method: string, params: unknown): Promise<{ ok: boolean; result?: any; error?: { code: string } }>;
  close(): void;
}

async function connect(port: number): Promise<Rpc> {
  const token = readFileSync(join(dataDir, 'token'), 'utf8').trim();
  const ws = await new Promise<WebSocket>((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers: { authorization: `Bearer ${token}` } });
    w.once('open', () => res(w));
    w.once('error', rej);
  });
  let id = 0;
  const waiting = new Map<number, (f: any) => void>();
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString());
    if (f.t === 'res') waiting.get(f.id)?.(f);
  });
  return {
    call: (method, params) =>
      new Promise((res) => {
        const n = ++id;
        waiting.set(n, res);
        ws.send(JSON.stringify({ t: 'req', id: n, method, params }));
      }),
    close: () => ws.close(),
  };
}

afterAll(async () => {
  await stopDaemon();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

describe('resume after a daemon restart', () => {
  it('leaves old terminals exited until restarted, but still opens new ones', async () => {
    let rpc = await connect(await startDaemon());
    const project = (await rpc.call('projects.open', { path: projectDir })).result;
    const created = await rpc.call('panes.create', {
      projectId: project.id,
      kind: 'terminal',
      rect: { x: 0, y: 0, w: 400, h: 300 },
      config: { shell: 'powershell', cwd: projectDir },
    });
    const paneId = created.result.id as string;
    expect((await rpc.call('term.open', { paneId, cols: 80, rows: 24 })).ok).toBe(true);
    await stopDaemon(rpc);
    rpc.close();

    // Boot #2: the shell is gone, and nothing is started on its own.
    rpc = await connect(await startDaemon());
    const attach = await rpc.call('term.attach', { paneId });
    expect(attach.ok).toBe(true);
    expect(attach.result).toMatchObject({ alive: false, snapshot: '' });
    expect((await rpc.call('term.input', { paneId, data: 'x' })).error?.code).toBe('NOT_FOUND');

    // "Reiniciar" starts the same pane again.
    expect((await rpc.call('term.restart', { paneId, cols: 80, rows: 24 })).ok).toBe(true);
    expect((await rpc.call('term.attach', { paneId })).result.alive).toBe(true);

    // A pane created after this boot is not stale: attach has nothing yet, so the UI opens it.
    const fresh = await rpc.call('panes.create', {
      projectId: project.id,
      kind: 'terminal',
      rect: { x: 500, y: 0, w: 400, h: 300 },
      config: { shell: 'powershell', cwd: projectDir },
    });
    expect((await rpc.call('term.attach', { paneId: fresh.result.id })).error?.code).toBe('NOT_FOUND');
    await stopDaemon(rpc);
    rpc.close();
  }, 60_000);
});
