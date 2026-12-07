import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { listAces } from '../src/daemon/security/acl.js';

const root = resolve(import.meta.dirname, '..');
const entry = join(root, 'out', 'daemon', 'index.mjs');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-int-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-proj-'));
const env = { ...process.env, QUADRO_DATA_DIR: dataDir };

let daemon: ChildProcess;
let port = 0;
let token = '';

function startDaemon(): ChildProcess {
  return spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function waitReady(child: ChildProcess): Promise<number> {
  return new Promise((res, rej) => {
    let out = '';
    const timer = setTimeout(() => rej(new Error(`daemon did not start: ${out}`)), 15_000);
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /ready on 127\.0\.0\.1:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        res(Number(m[1]));
      }
    });
    child.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    child.once('exit', (c) => rej(new Error(`daemon exited early (${c}): ${out}`)));
  });
}

const base = () => `http://127.0.0.1:${port}`;

beforeAll(async () => {
  daemon = startDaemon();
  port = await waitReady(daemon);
  token = readFileSync(join(dataDir, 'token'), 'utf8').trim();
}, 60_000);

afterAll(async () => {
  if (daemon.exitCode === null) {
    daemon.kill();
    await new Promise((r) => daemon.once('exit', r));
  }
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

describe('daemon HTTP', () => {
  it('/health without token → 401', async () => {
    expect((await fetch(`${base()}/health`)).status).toBe(401);
  });

  it('/health with Origin → 403', async () => {
    const res = await fetch(`${base()}/health`, { headers: { authorization: `Bearer ${token}`, origin: 'http://evil.example' } });
    expect(res.status).toBe(403);
  });

  it('/health with token → 200', async () => {
    const res = await fetch(`${base()}/health`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ pid: daemon.pid });
  });
});

describe('daemon WebSocket', () => {
  function open(headers: Record<string, string>): Promise<WebSocket> {
    return new Promise((res, rej) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers });
      ws.once('open', () => res(ws));
      ws.once('unexpected-response', (_q, r) => rej(new Error(`HTTP ${r.statusCode}`)));
      ws.once('error', rej);
    });
  }

  it('rejects upgrade without token and with Origin', async () => {
    await expect(open({})).rejects.toThrow('HTTP 401');
    await expect(open({ authorization: `Bearer ${token}`, origin: 'http://evil.example' })).rejects.toThrow('HTTP 403');
  });

  it('serves RPC and broadcasts events', async () => {
    const ws = await open({ authorization: `Bearer ${token}` });
    const frames: any[] = [];
    ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
    const call = async (id: number, method: string, params: unknown) => {
      ws.send(JSON.stringify({ t: 'req', id, method, params }));
      for (let i = 0; i < 200; i++) {
        const f = frames.find((x) => x.t === 'res' && x.id === id);
        if (f) return f;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('no response');
    };

    expect((await call(1, 'daemon.hello', {})).result).toMatchObject({ pid: daemon.pid, protocol: 1 });
    expect(await call(2, 'nope', {})).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await call(3, 'projects.open', { path: 'relative' })).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });

    const prj = (await call(4, 'projects.open', { path: projectDir })).result;
    const pane = (
      await call(5, 'panes.create', { projectId: prj.id, kind: 'note', rect: { x: 0, y: 0, w: 200, h: 100 } })
    ).result;
    expect(pane.number).toBe(1);
    expect(frames.some((f) => f.t === 'evt' && f.topic === 'pane.created' && f.data.id === pane.id)).toBe(true);

    await call(6, 'notes.save', { paneId: pane.id, body: 'hello' });
    expect((await call(7, 'notes.get', { paneId: pane.id })).result.body).toBe('hello');
    expect((await call(8, 'panes.list', { projectId: prj.id })).result).toHaveLength(1);

    // panes.arrange: a far-away loose note moves next to the first one and the move is persisted
    const far = (await call(9, 'panes.create', { projectId: prj.id, kind: 'note', rect: { x: 5000, y: 5000, w: 200, h: 100 } })).result;
    expect((await call(10, 'panes.arrange', { projectId: prj.id })).result).toEqual({ moved: 1 });
    const after = (await call(11, 'panes.list', { projectId: prj.id })).result.find((p: { id: string }) => p.id === far.id);
    expect(after.rect).toEqual({ x: 224, y: 0, w: 200, h: 100 });
    expect(frames.some((f) => f.t === 'evt' && f.topic === 'pane.updated' && f.data.id === far.id)).toBe(true);

    // explorer prefs round-trip; coordinator.find never creates one
    expect((await call(12, 'explorer.get', { projectId: prj.id })).result).toEqual({ manual: false, order: [] });
    await call(13, 'explorer.set', { projectId: prj.id, prefs: { manual: true, order: [far.id, pane.id] } });
    expect((await call(14, 'explorer.get', { projectId: prj.id })).result).toEqual({ manual: true, order: [far.id, pane.id] });
    expect((await call(15, 'coordinator.find', { projectId: prj.id })).result).toEqual({ paneId: null });
    const coord = (await call(16, 'coordinator.ensure', { projectId: prj.id })).result;
    expect((await call(17, 'coordinator.find', { projectId: prj.id })).result).toEqual({ paneId: coord.paneId });
    ws.close();
  });
});

describe('daemon lifecycle', () => {
  it('a second instance exits with code 3', async () => {
    const second = startDaemon();
    const code = await new Promise<number | null>((r) => second.once('exit', r));
    expect(code).toBe(3);
  });

  it.skipIf(process.platform !== 'win32')('token and daemon.json are restricted to the current user', async () => {
    for (const f of ['token', 'daemon.json']) {
      const aces = await listAces(join(dataDir, f));
      expect(aces, f).toHaveLength(1);
      expect(aces[0]?.toLowerCase()).toContain((process.env['USERNAME'] ?? '').toLowerCase());
    }
    expect(readFileSync(join(dataDir, 'daemon.json'), 'utf8')).not.toContain(token);
  });

  it('daemon.shutdown stops the process and removes daemon.json', async () => {
    const exited = new Promise<number | null>((r) => daemon.once('exit', r));
    const ws = await new Promise<WebSocket>((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers: { authorization: `Bearer ${token}` } });
      w.once('open', () => res(w));
      w.once('error', rej);
    });
    ws.send(JSON.stringify({ t: 'req', id: 1, method: 'daemon.shutdown', params: {} }));
    expect(await exited).toBe(0);
    expect(() => readFileSync(join(dataDir, 'daemon.json'))).toThrow();
  });
});
