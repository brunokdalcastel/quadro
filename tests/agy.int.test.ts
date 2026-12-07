import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentManager } from '../src/daemon/agents/agentManager.js';
import { PaneTokens } from '../src/daemon/control/paneTokens.js';
import { AgyHarness } from '../src/daemon/harnesses/agy/agyHarness.js';
import { spawnAgent } from '../src/daemon/harnesses/exe.js';
import { nullLogger } from '../src/daemon/log.js';
import { RpcRouter } from '../src/daemon/server/rpc.js';
import { openDb } from '../src/daemon/store/db.js';
import { createStore } from '../src/daemon/store/index.js';
import type { AgentEvent } from '../src/shared/types.js';

const root = resolve(import.meta.dirname, '..');
const fake = join(root, 'tests', 'fakes', 'fake-agy.mjs');
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-agy-proj-'));
const logDir = mkdtempSync(join(tmpdir(), 'quadro-agy-log-'));

let mode = 'simple';
let logFile = join(logDir, 'a.jsonl');
let logSeq = 0;

const store = createStore(openDb(':memory:'));
const router = new RpcRouter(nullLogger);
const events: { paneId: string; event: AgentEvent }[] = [];
router.addConnection({
  send: (text) => {
    const m = JSON.parse(text) as { topic: string; data: { paneId: string; event: AgentEvent } };
    if (m.topic === 'agent.event') events.push(m.data);
  },
});

const agents = new AgentManager({
  store,
  router,
  log: nullLogger,
  tokens: new PaneTokens(),
  getUrl: () => 'http://127.0.0.1:1',
  mcpEntry: join(root, 'out', 'mcp', 'index.mjs'),
  harnessFactory: () =>
    new AgyHarness({
      spawnOverride: (args, o) => spawnAgent(process.execPath, [fake, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: mode, FAKE_AGY_LOG: logFile } }),
    }),
});

function newAgyPane(permissionMode: 'ask' | 'acceptEdits' | 'bypass' = 'ask', extra: Record<string, unknown> = {}): string {
  const project = store.projects.open(projectDir);
  return store.panes.create({
    projectId: project.id,
    kind: 'agent',
    rect: { x: 0, y: 0, w: 400, h: 300 },
    config: { agent: 'antigravity', role: 'solo', permissionMode, ...extra },
  } as Parameters<typeof store.panes.create>[0]).id;
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 15_000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const evOf = (paneId: string, type: AgentEvent['type']) => events.filter((e) => e.paneId === paneId && e.event.type === type).map((e) => e.event);
const turnEnds = (paneId: string) => evOf(paneId, 'turn.end') as Extract<AgentEvent, { type: 'turn.end' }>[];
const approvalReqs = (paneId: string) => evOf(paneId, 'approval.request') as Extract<AgentEvent, { type: 'approval.request' }>[];
const fakeLog = () =>
  readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown> & { kind: string });

afterAll(async () => {
  await agents.stopAll();
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(logDir, { recursive: true, force: true });
});

beforeEach(() => {
  events.length = 0;
  logFile = join(logDir, `${(logSeq += 1)}.jsonl`);
});

describe('agy harness with fake-agy', () => {
  it('runs a full turn, stores the transcript and the session id', async () => {
    mode = 'simple';
    const paneId = newAgyPane();
    const st = await agents.start(paneId);
    expect(st.status).toBe('idle');
    await agents.send(paneId, 'diga oi');
    await waitFor(() => turnEnds(paneId)[0], 15_000, 'turn.end');
    expect(turnEnds(paneId)[0]).toMatchObject({ reason: 'completed', lastText: 'Oi do agy', usage: { used: 7, size: 1000 } });
    await waitFor(() => agents.state(paneId).status === 'idle' && agents.state(paneId).lastText !== '');

    const t = agents.transcript(paneId, undefined, 200);
    expect(t.items.map((i) => i.kind)).toEqual(['user', 'text', 'turn.end']);
    expect(evOf(paneId, 'text.delta').length).toBe(2);

    const pane = store.panes.get(paneId);
    expect(pane?.kind === 'agent' && pane.config.sessionId).toMatch(/^fake-/);
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000, 'cleanup');
  });

  it('passes the quadro MCP in session/new and keeps the token out of argv', async () => {
    mode = 'simple';
    const paneId = newAgyPane('ask');
    await agents.start(paneId);
    const log = fakeLog();
    const argv = log.find((l) => l.kind === 'argv') as unknown as { args: string[]; token: string };
    expect(argv.args).toEqual(['acp', '--disable-telemetry']);
    expect(argv.token).toBeTruthy();
    expect(argv.args.join(' ')).not.toContain(argv.token);
    const sn = log.find((l) => l.kind === 'session/new') as unknown as { mcpServers: { name: string; env: { name: string; value: string }[] }[] };
    expect(sn.mcpServers[0]?.name).toBe('quadro');
    expect(sn.mcpServers[0]?.env.map((e) => e.name).sort()).toEqual(['QUADRO_PANE_TOKEN', 'QUADRO_URL']);
    expect(log.find((l) => l.kind === 'session/set_mode')).toMatchObject({ modeId: 'default' });
    await agents.stop(paneId);
  });

  it('maps permission modes to flags and ACP modes', async () => {
    mode = 'simple';
    const a = newAgyPane('bypass');
    await agents.start(a);
    let log = fakeLog();
    expect((log.find((l) => l.kind === 'argv') as unknown as { args: string[] }).args).toContain('--dangerously-skip-permissions');
    expect(log.find((l) => l.kind === 'session/set_mode')).toBeUndefined();
    await agents.stop(a);

    logFile = join(logDir, `${(logSeq += 1)}.jsonl`);
    const b = newAgyPane('acceptEdits');
    await agents.start(b);
    log = fakeLog();
    expect(log.find((l) => l.kind === 'session/set_mode')).toMatchObject({ modeId: 'accept-edits' });
    await agents.stop(b);
  });

  it('selects the configured model', async () => {
    mode = 'simple';
    const paneId = newAgyPane('ask', { model: 'gemini-3.8-flash-low' });
    await agents.start(paneId);
    expect(fakeLog().find((l) => l.kind === 'session/set_model')).toMatchObject({ modelId: 'gemini-3.8-flash-low' });
    await agents.stop(paneId);
  });

  it('resumes the stored session and does not replay old history into the transcript', async () => {
    mode = 'simple';
    const paneId = newAgyPane();
    await agents.start(paneId);
    const pane = store.panes.get(paneId);
    const sid = pane?.kind === 'agent' ? pane.config.sessionId : undefined;
    expect(sid).toBeTruthy();
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000);

    events.length = 0;
    await agents.start(paneId);
    expect(evOf(paneId, 'session')[0]).toMatchObject({ type: 'session', sessionId: sid });
    expect(fakeLog().some((l) => l.kind === 'session/load')).toBe(true);
    await agents.send(paneId, 'again');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(evOf(paneId, 'text.delta').map((e) => (e.type === 'text.delta' ? e.delta : '')).join('')).toBe('Oi do agy');
    expect(evOf(paneId, 'user')).toHaveLength(1);
    await agents.stop(paneId);
  });

  it('fails to start with a clear error when the session cannot be loaded', async () => {
    mode = 'simple';
    const paneId = newAgyPane('ask', { sessionId: 'bogus-session' });
    await expect(agents.start(paneId)).rejects.toThrow(/unknown session/);
    expect(agents.isRunning(paneId)).toBe(false);
  });

  it('asks for permission and runs the tool on allow', async () => {
    mode = 'approval';
    const paneId = newAgyPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    const req = await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    expect(req.title).toBe('Allow run_command?');
    expect(req.detail).toContain('echo hi');
    expect(agents.state(paneId).status).toBe('awaiting_approval');

    agents.approve(paneId, req.approvalId, 'allow');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.lastText).toBe('command ran');
    const kinds = agents.transcript(paneId, undefined, 200).items.map((i) => i.kind);
    expect(kinds).toEqual(['user', 'tool.start', 'approval.request', 'approval.resolved', 'tool.end', 'text', 'turn.end']);
    expect(evOf(paneId, 'tool.end')[0]).toMatchObject({ ok: true, output: 'hi\n' });
    await agents.stop(paneId);
  });

  it('rejects the tool when the user denies', async () => {
    mode = 'approval';
    const paneId = newAgyPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    const req = await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    agents.approve(paneId, req.approvalId, 'deny');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.lastText).toBe('command denied');
    expect(evOf(paneId, 'tool.end')[0]).toMatchObject({ ok: false });
    await agents.stop(paneId);
  });

  it('stopping with an approval pending denies it and cleans up', async () => {
    mode = 'approval';
    const paneId = newAgyPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000, 'cleanup');
    expect(agents.state(paneId).pendingApprovals).toHaveLength(0);
  });

  it('interrupt ends a running turn as interrupted', async () => {
    mode = 'slow';
    const paneId = newAgyPane();
    await agents.start(paneId);
    await agents.send(paneId, 'count');
    await waitFor(() => evOf(paneId, 'text.delta').length >= 2, 15_000, 'deltas');
    expect(agents.state(paneId).status).toBe('working');
    await agents.interrupt(paneId);
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.reason).toBe('interrupted');
    await waitFor(() => agents.state(paneId).status === 'idle');
    await agents.stop(paneId);
  });

  it('prefixes the system prompt of a master on the first message only', async () => {
    mode = 'simple';
    const harness = new AgyHarness({
      spawnOverride: (args, o) => spawnAgent(process.execPath, [fake, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: 'simple', FAKE_AGY_LOG: logFile } }),
    });
    const out: AgentEvent[] = [];
    await harness.start(
      { paneId: 'p', cwd: projectDir, role: 'master', permissionMode: 'ask', systemPrompt: 'YOU ARE MASTER', mcp: { command: 'x', args: [], env: {} } },
      (e) => out.push(e),
    );
    await harness.send('first');
    await waitFor(() => out.some((e) => e.type === 'turn.end'));
    await harness.send('second');
    await waitFor(() => out.filter((e) => e.type === 'turn.end').length === 2);
    const prompts = fakeLog().filter((l) => l.kind === 'prompt') as unknown as { text: string }[];
    expect(prompts[0]?.text).toContain('YOU ARE MASTER');
    expect(prompts[0]?.text).toContain('first');
    expect(prompts[1]?.text).toBe('second');
    await harness.stop();
  });
  it('saves attached images as files when the agent does not advertise image support', async () => {
    mode = 'simple';
    const harness = new AgyHarness({
      spawnOverride: (args, o) => spawnAgent(process.execPath, [fake, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: 'simple', FAKE_AGY_LOG: logFile } }),
    });
    const out: AgentEvent[] = [];
    await harness.start({ paneId: 'p', cwd: projectDir, role: 'solo', permissionMode: 'ask', mcp: { command: 'x', args: [], env: {} } }, (e) => out.push(e));
    await harness.send('olha isso', [{ mediaType: 'image/png', data: Buffer.from('fake-png-bytes').toString('base64') }]);
    await waitFor(() => out.some((e) => e.type === 'turn.end'));
    const prompt = (fakeLog().filter((l) => l.kind === 'prompt') as unknown as { text: string }[])[0]?.text ?? '';
    expect(prompt).toContain('olha isso');
    expect(prompt).toContain('Imagens anexadas');
    const path = /- (.+.png)/.exec(prompt)?.[1];
    expect(path).toBeDefined();
    expect(readFileSync(path as string, 'utf8')).toBe('fake-png-bytes');
    await harness.stop();
  });
});
