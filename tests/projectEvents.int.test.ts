// Fase 6 (0.7): the real daemon (out/) records the project event log and indexes transcripts for search.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

const root = resolve(import.meta.dirname, '..');
const entry = join(root, 'out', 'daemon', 'index.mjs');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-events-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-events-proj-'));

let daemon: ChildProcess;
let ws: WebSocket;
let nextId = 0;
const waiting = new Map<number, (f: { ok: boolean; result?: unknown; error?: { message: string } }) => void>();
const topics: { topic: string; data: unknown }[] = [];

function call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
  const id = ++nextId;
  return new Promise((res, rej) => {
    waiting.set(id, (f) => (f.ok ? res(f.result as T) : rej(new Error(`${method}: ${f.error?.message}`))));
    ws.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 20_000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  daemon = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry], {
    env: { ...process.env, QUADRO_DATA_DIR: dataDir, QUADRO_TEST_AGENT_SCRIPTS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise<number>((res, rej) => {
    let out = '';
    const timer = setTimeout(() => rej(new Error(`daemon did not start: ${out}`)), 15_000);
    daemon.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /ready on 127\.0\.0\.1:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        res(Number(m[1]));
      }
    });
    daemon.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    daemon.once('exit', (c) => rej(new Error(`daemon exited early (${c}): ${out}`)));
  });
  const token = readFileSync(join(dataDir, 'token'), 'utf8').trim();
  ws = await new Promise<WebSocket>((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers: { authorization: `Bearer ${token}` } });
    w.once('open', () => res(w));
    w.once('error', rej);
  });
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString()) as { t: string; id: number; topic: string; data: unknown };
    if (f.t === 'res') waiting.get(f.id)?.(f as never);
    else if (f.t === 'evt') topics.push({ topic: f.topic, data: f.data });
  });
}, 60_000);

afterAll(async () => {
  ws?.close();
  if (daemon.exitCode === null) {
    daemon.kill();
    await new Promise((r) => daemon.once('exit', r));
  }
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

describe('project events and search (daemon)', () => {
  it('a turn of a fake agent is logged in order and its reply is searchable', async () => {
    await call('clis.setPath', { kind: 'claude', path: join(root, 'tests', 'fakes', 'fake-claude.mjs') });
    const project = await call<{ id: string }>('projects.open', { path: projectDir });
    const pane = await call<{ id: string; number: number }>('panes.create', {
      projectId: project.id,
      kind: 'agent',
      title: 'Buscador',
      rect: { x: 0, y: 0, w: 400, h: 300 },
      config: { agent: 'claude', role: 'solo', permissionMode: 'auto' },
    });
    await call('agent.start', { paneId: pane.id });
    await call('agent.send', { paneId: pane.id, text: 'diga olá' });
    await waitFor(
      () => topics.some((t) => t.topic === 'agent.event' && (t.data as { paneId: string; event: { type: string } }).paneId === pane.id && (t.data as { event: { type: string } }).event.type === 'turn.end'),
      20_000,
      'turn.end',
    );

    const search = await call<{ hits: { paneId: string; source: string; snippet: string }[]; indexing: boolean }>('search.query', { projectId: project.id, q: 'tudo bem' });
    expect(search.indexing).toBe(false);
    expect(search.hits).toEqual([expect.objectContaining({ paneId: pane.id, source: 'transcript', snippet: 'Oi, tudo bem?' })]);
    expect((await call<{ hits: unknown[] }>('search.query', { projectId: project.id, q: 'diga ola' })).hits).toHaveLength(1);

    await call('panes.delete', { id: pane.id });
    const events = await call<{ id: number; kind: string; paneId?: string; paneTitle?: string; paneNumber?: number }[]>('events.list', { projectId: project.id });
    const kinds = events.map((e) => e.kind).reverse();
    expect(kinds).toEqual(['pane.created', 'turn.started', 'turn.completed', 'pane.closed']);
    expect(events.every((e) => e.paneId === pane.id && e.paneTitle === 'Buscador' && e.paneNumber === pane.number)).toBe(true);
    // the closed pane's transcript left the index with it
    expect((await call<{ hits: unknown[] }>('search.query', { projectId: project.id, q: 'tudo bem' })).hits).toEqual([]);
    expect(await call('events.list', { projectId: project.id, kinds: ['pane.closed'] })).toHaveLength(1);
    // Fase 9: each entry was also broadcast live, in the same order and with the same id
    const live = await waitFor(() => {
      const l = topics.filter((t) => t.topic === 'events.appended').map((t) => t.data as { projectId: string; event: { id: number; kind: string } });
      return l.length >= 4 && l;
    }, 5_000, 'events.appended');
    expect(live.every((l) => l.projectId === project.id)).toBe(true);
    expect(live.map((l) => l.event.kind)).toEqual(kinds);
    expect(live.map((l) => l.event.id)).toEqual(events.map((e) => e.id).reverse());
  });
});
