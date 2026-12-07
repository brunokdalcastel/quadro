import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentManager } from '../src/daemon/agents/agentManager.js';
import { PaneTokens } from '../src/daemon/control/paneTokens.js';
import { CodexHarness } from '../src/daemon/harnesses/codex/codexHarness.js';
import { spawnAgent } from '../src/daemon/harnesses/exe.js';
import { nullLogger } from '../src/daemon/log.js';
import { RpcRouter } from '../src/daemon/server/rpc.js';
import { openDb } from '../src/daemon/store/db.js';
import { createStore } from '../src/daemon/store/index.js';
import type { AgentEvent } from '../src/shared/types.js';

const root = resolve(import.meta.dirname, '..');
const fake = join(root, 'tests', 'fakes', 'fake-codex.mjs');
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-codex-proj-'));

let mode = 'simple';
let lastEnv: NodeJS.ProcessEnv = {};
let lastArgs: string[] = [];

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
    new CodexHarness({
      spawnOverride: (args, o) => {
        lastEnv = o.env;
        lastArgs = args;
        return spawnAgent(process.execPath, [fake, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: mode } });
      },
    }),
});

function newCodexPane(permissionMode: 'ask' | 'acceptEdits' | 'bypass' = 'ask', sessionId?: string): string {
  const project = store.projects.open(projectDir);
  return store.panes.create({
    projectId: project.id,
    kind: 'agent',
    rect: { x: 0, y: 0, w: 400, h: 300 },
    config: { agent: 'codex', role: 'solo', permissionMode, ...(sessionId !== undefined && { sessionId }) },
  }).id;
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

afterAll(async () => {
  await agents.stopAll();
  rmSync(projectDir, { recursive: true, force: true });
});

beforeEach(() => {
  events.length = 0;
});

describe('codex harness with fake-codex', () => {
  it('runs a full turn, stores the transcript and the thread id as session', async () => {
    mode = 'simple';
    const paneId = newCodexPane();
    const st = await agents.start(paneId);
    expect(st.status).toBe('idle');
    await agents.send(paneId, 'diga oi');
    await waitFor(() => turnEnds(paneId)[0], 15_000, 'turn.end');
    expect(turnEnds(paneId)[0]).toMatchObject({ reason: 'completed', lastText: 'Oi do Codex', usage: { total: { totalTokens: 7 } } });
    await waitFor(() => agents.state(paneId).status === 'idle' && agents.state(paneId).lastText !== '');

    const t = agents.transcript(paneId, undefined, 200);
    expect(t.items.map((i) => i.kind)).toEqual(['user', 'text', 'turn.end']);
    expect(evOf(paneId, 'text.delta').length).toBe(2);

    const pane = store.panes.get(paneId);
    expect(pane?.kind === 'agent' && pane.config.sessionId).toMatch(/^thr_/);
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000, 'cleanup');
  });

  it('injects the quadro MCP by -c without leaking the pane token into argv', async () => {
    mode = 'simple';
    const paneId = newCodexPane();
    await agents.start(paneId);
    expect(lastArgs[0]).toBe('app-server');
    expect(lastArgs.some((a) => a.startsWith('mcp_servers.quadro.command='))).toBe(true);
    expect(lastArgs).toContain('mcp_servers.quadro.env_vars=["QUADRO_URL","QUADRO_PANE_TOKEN"]');
    const token = lastEnv['QUADRO_PANE_TOKEN'];
    expect(token).toBeTruthy();
    expect(lastArgs.join(' ')).not.toContain(token as string);
    await agents.stop(paneId);
  });

  it('resumes the stored thread after a restart', async () => {
    mode = 'simple';
    const paneId = newCodexPane();
    await agents.start(paneId);
    const pane = store.panes.get(paneId);
    const sid = pane?.kind === 'agent' ? pane.config.sessionId : undefined;
    expect(sid).toBeTruthy();
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000);

    events.length = 0;
    await agents.start(paneId);
    const session = evOf(paneId, 'session')[0];
    expect(session).toMatchObject({ type: 'session', sessionId: sid });
    await agents.send(paneId, 'again');
    await waitFor(() => turnEnds(paneId)[0]);
    await agents.stop(paneId);
  });

  it('fails to start with a clear error when the thread cannot be resumed', async () => {
    mode = 'simple';
    const paneId = newCodexPane('ask', 'bogus-session');
    await expect(agents.start(paneId)).rejects.toThrow(/no rollout found/);
    expect(agents.isRunning(paneId)).toBe(false);
  });

  it('asks for command approval and runs the command on allow', async () => {
    mode = 'approval';
    const paneId = newCodexPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    const req = await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    expect(req.title).toBe('Allow command?');
    expect(req.detail).toContain('echo hi');
    expect(agents.state(paneId).status).toBe('awaiting_approval');

    agents.approve(paneId, req.approvalId, 'allow');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.lastText).toBe('command ran');
    const kinds = agents.transcript(paneId, undefined, 200).items.map((i) => i.kind);
    expect(kinds).toEqual(['user', 'approval.request', 'approval.resolved', 'tool.start', 'tool.end', 'text', 'turn.end']);
    expect(evOf(paneId, 'tool.end')[0]).toMatchObject({ ok: true, output: 'hi\n' });
    await agents.stop(paneId);
  });

  it('declines the command when the user denies', async () => {
    mode = 'approval';
    const paneId = newCodexPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    const req = await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    agents.approve(paneId, req.approvalId, 'deny');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.lastText).toBe('command denied');
    expect(evOf(paneId, 'tool.end')[0]).toMatchObject({ ok: false });
    await agents.stop(paneId);
  });

  it('acceptEdits auto-accepts file changes without asking', async () => {
    mode = 'edit';
    const paneId = newCodexPane('acceptEdits');
    await agents.start(paneId);
    await agents.send(paneId, 'edit');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(approvalReqs(paneId)).toHaveLength(0);
    expect(turnEnds(paneId)[0]?.lastText).toBe('edited');
    await agents.stop(paneId);
  });

  it('ask mode asks before file changes', async () => {
    mode = 'edit';
    const paneId = newCodexPane('ask');
    await agents.start(paneId);
    await agents.send(paneId, 'edit');
    const req = await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    expect(req.title).toBe('Allow file changes?');
    agents.approve(paneId, req.approvalId, 'deny');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.lastText).toBe('edit denied');
    await agents.stop(paneId);
  });

  it('stopping the agent with an approval pending denies it and cleans up', async () => {
    mode = 'approval';
    const paneId = newCodexPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    await waitFor(() => approvalReqs(paneId)[0], 15_000, 'approval.request');
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000, 'cleanup');
    expect(agents.state(paneId).pendingApprovals).toHaveLength(0);
  });

  it('interrupt ends a running turn as interrupted', async () => {
    mode = 'slow';
    const paneId = newCodexPane();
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

  it('lists visible models from model/list', async () => {
    mode = 'simple';
    await expect(agents.models('codex')).resolves.toEqual(['fake-a', 'fake-b']);
  });
});
