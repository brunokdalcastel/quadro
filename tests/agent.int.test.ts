import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GuardMonitor } from '../src/daemon/rules/guardMonitor.js';
import { AgentManager } from '../src/daemon/agents/agentManager.js';
import { createControlHandler } from '../src/daemon/control/controlRoutes.js';
import { PaneTokens } from '../src/daemon/control/paneTokens.js';
import { ClaudeHarness } from '../src/daemon/harnesses/claude/claudeHarness.js';
import { spawnAgent } from '../src/daemon/harnesses/exe.js';
import { nullLogger } from '../src/daemon/log.js';
import { createHttpServer, listenLoopback } from '../src/daemon/server/http.js';
import { RpcRouter } from '../src/daemon/server/rpc.js';
import { openDb } from '../src/daemon/store/db.js';
import { createStore } from '../src/daemon/store/index.js';
import type { AgentEvent, Pane } from '../src/shared/types.js';

const root = resolve(import.meta.dirname, '..');
const fake = join(root, 'tests', 'fakes', 'fake-claude.mjs');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-agent-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-agent-proj-'));
process.env['QUADRO_DATA_DIR'] = dataDir;

const UI_TOKEN = 'ui-token-for-test';
let mode = 'simple';
let lastEnv: NodeJS.ProcessEnv = {};
let lastArgs: string[] = [];

const store = createStore(openDb(':memory:'));
const router = new RpcRouter(nullLogger);
const tokens = new PaneTokens();
let port = 0;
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
  tokens,
  getUrl: () => `http://127.0.0.1:${port}`,
  mcpEntry: join(root, 'out', 'mcp', 'index.mjs'),
  protectedFor: () => [{ name: 'testes', paths: ['**/tests/**', '**/*.test.*'] }, { name: 'ci', paths: ['.github/workflows/**'] }],
  harnessFactory: () =>
    new ClaudeHarness({
      spawnOverride: (args, o) => {
        lastEnv = o.env;
        lastArgs = args;
        return spawnAgent(process.execPath, [fake, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: mode } });
      },
    }),
});
const http = createHttpServer({
  token: UI_TOKEN,
  log: nullLogger,
  startedAt: Date.now(),
  resolvePaneToken: (t) => tokens.resolve(t),
  control: createControlHandler({ agents, log: nullLogger }),
});

function newAgentPane(role: 'master' | 'worker' | 'solo' = 'solo'): string {
  const project = store.projects.open(projectDir);
  return store.panes.create({
    projectId: project.id,
    kind: 'agent',
    rect: { x: 0, y: 0, w: 400, h: 300 },
    config: { agent: 'claude', role, permissionMode: 'ask' },
  }).id;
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
const evOf = (paneId: string, type: AgentEvent['type']) => events.filter((e) => e.paneId === paneId && e.event.type === type).map((e) => e.event);
const turnEnds = (paneId: string) => evOf(paneId, 'turn.end') as Extract<AgentEvent, { type: 'turn.end' }>[];

beforeAll(async () => {
  port = await listenLoopback(http);
}, 60_000);

afterAll(async () => {
  await agents.stopAll();
  await new Promise<void>((r) => http.close(() => r()));
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

beforeEach(() => {
  events.length = 0;
});

describe('claude harness with fake-claude', () => {
  it('runs a full turn, persists the transcript and the session id', async () => {
    mode = 'simple';
    const paneId = newAgentPane();
    const st = await agents.start(paneId);
    expect(st.status).toBe('idle');
    await agents.send(paneId, 'diga oi');
    await waitFor(() => turnEnds(paneId)[0], 20_000, 'turn.end');
    expect(turnEnds(paneId)[0]).toMatchObject({ reason: 'completed', lastText: 'Oi, tudo bem?' });
    await waitFor(() => agents.state(paneId).status === 'idle' && agents.state(paneId).lastText !== '');

    const t = agents.transcript(paneId, undefined, 200);
    expect(t.items.map((i) => i.kind)).toEqual(['user', 'text', 'turn.end']);
    expect(t.items[0]?.text).toBe('diga oi');
    expect(t.lastText).toBe('Oi, tudo bem?');
    // deltas are broadcast but never stored
    expect(evOf(paneId, 'text.delta').length).toBeGreaterThan(0);

    const pane = store.panes.get(paneId);
    expect(pane?.kind === 'agent' && pane.config.sessionId).toBeTruthy();
    expect(lastEnv['MCP_TOOL_TIMEOUT']).toBe('86400000');
    expect(lastArgs).toContain('--permission-prompt-tool');

    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000, 'cleanup');
    expect(evOf(paneId, 'status').some((e) => e.type === 'status' && e.status === 'exited')).toBe(true);
  });

  it('resumes with the stored session id after a restart', async () => {
    mode = 'simple';
    const paneId = newAgentPane();
    await agents.start(paneId);
    await agents.send(paneId, 'one');
    await waitFor(() => turnEnds(paneId)[0]);
    const pane = store.panes.get(paneId);
    const sid = pane?.kind === 'agent' ? pane.config.sessionId : undefined;
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000);

    await agents.start(paneId);
    expect(lastArgs.join(' ')).toContain(`--resume ${sid}`);
    await agents.stop(paneId);
  });

  it('error mode ends the turn with reason error and an error event', async () => {
    mode = 'error';
    const paneId = newAgentPane();
    await agents.start(paneId);
    await agents.send(paneId, 'x');
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.reason).toBe('error');
    expect(evOf(paneId, 'error').length).toBeGreaterThan(0);
    await agents.stop(paneId);
  });

  it('interrupt ends a running turn as interrupted', async () => {
    mode = 'slow';
    const paneId = newAgentPane();
    await agents.start(paneId);
    await agents.send(paneId, 'count');
    await waitFor(() => evOf(paneId, 'text.delta').length >= 2, 20_000, 'deltas');
    expect(agents.state(paneId).status).toBe('working');
    await agents.interrupt(paneId);
    await waitFor(() => turnEnds(paneId)[0]);
    expect(turnEnds(paneId)[0]?.reason).toBe('interrupted');
    await waitFor(() => agents.state(paneId).status === 'idle');
    await agents.stop(paneId);
  });

  it('setContext: refuses BUSY while working, then restarts lean with --resume and back to full', async () => {
    mode = 'slow';
    const paneId = newAgentPane();
    await agents.start(paneId);
    expect(lastArgs).not.toContain('--strict-mcp-config'); // a solo pane starts full
    await agents.send(paneId, 'count');
    await waitFor(() => agents.state(paneId).status === 'working', 20_000, 'working');
    await expect(agents.setContext(paneId, 'lean')).rejects.toMatchObject({ code: 'BUSY' });
    await agents.interrupt(paneId);
    await waitFor(() => turnEnds(paneId)[0], 20_000, 'turn.end');
    await waitFor(() => agents.state(paneId).status === 'idle');
    const sid = (store.panes.get(paneId) as Extract<Pane, { kind: 'agent' }>).config.sessionId;

    mode = 'simple';
    const updated = await agents.setContext(paneId, 'lean');
    expect(updated.kind === 'agent' && updated.config.context).toBe('lean');
    expect(agents.isRunning(paneId)).toBe(true);
    expect(lastArgs).toContain('--strict-mcp-config');
    expect(lastArgs).toContain('--disable-slash-commands');
    expect(lastArgs.join(' ')).toContain(`--resume ${sid}`);

    await agents.setContext(paneId, 'full');
    expect(lastArgs).not.toContain('--strict-mcp-config');
    await agents.stop(paneId);
    await waitFor(() => !agents.isRunning(paneId), 5000);

    // a stopped pane only records the profile
    const before = lastArgs;
    const p = await agents.setContext(paneId, 'lean');
    expect(p.kind === 'agent' && p.config.context).toBe('lean');
    expect(agents.isRunning(paneId)).toBe(false);
    expect(lastArgs).toBe(before);
  }, 60_000);

  it('context meter: keeps the last fill with its window, drops it when the session is cleared (0.9)', async () => {
    mode = 'simple';
    const paneId = newAgentPane();
    await agents.start(paneId);
    await agents.send(paneId, '[fake:context] encha');
    await waitFor(() => turnEnds(paneId)[0], 20_000, 'turn.end');
    const ctx = evOf(paneId, 'context');
    expect(ctx[0]).toEqual({ type: 'context', used: 150_000 });
    expect(ctx.at(-1)).toEqual({ type: 'context', used: 150_000, size: 200_000 });
    expect(agents.state(paneId).context).toEqual({ used: 150_000, size: 200_000 });
    expect(agents.transcript(paneId, undefined, 50).items.some((i) => i.kind === 'context')).toBe(false);

    await agents.stop(paneId);
    const pane = store.panes.get(paneId) as Extract<Pane, { kind: 'agent' }>;
    const { sessionId: _s, ...config } = pane.config;
    store.panes.update(paneId, { config });
    expect(agents.state(paneId).context).toBeUndefined();
  });

  it('rejects send when the agent is not running', async () => {
    const paneId = newAgentPane();
    await expect(agents.send(paneId, 'hi')).rejects.toThrow(/not running/);
  });
});

describe('permission_prompt through the real MCP server', () => {
  async function untilApproval(paneId: string) {
    return waitFor(
      () => evOf(paneId, 'approval.request')[0] as Extract<AgentEvent, { type: 'approval.request' }> | undefined,
      30_000,
      'approval.request',
    );
  }

  it('blocks until agent.approve(allow), then the tool runs', async () => {
    mode = 'tool';
    const paneId = newAgentPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    const req = await untilApproval(paneId);
    expect(req.title).toContain('Bash');
    expect(req.detail).toContain('echo hi');
    expect(agents.state(paneId).status).toBe('awaiting_approval');
    expect(agents.state(paneId).pendingApprovals).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 400));
    expect(turnEnds(paneId)).toHaveLength(0); // still blocked

    agents.approve(paneId, req.approvalId, 'allow');
    await waitFor(() => turnEnds(paneId)[0], 20_000, 'turn.end');
    expect(evOf(paneId, 'tool.end')[0]).toMatchObject({ ok: true, output: 'hi' });
    expect(evOf(paneId, 'approval.resolved')[0]).toMatchObject({ decision: 'allow' });
    expect(agents.state(paneId).pendingApprovals).toHaveLength(0);
    await agents.stop(paneId);
  });

  it('deny reaches the tool as an error result', async () => {
    mode = 'tool';
    const paneId = newAgentPane();
    await agents.start(paneId);
    await agents.send(paneId, 'run it');
    const req = await untilApproval(paneId);
    agents.approve(paneId, req.approvalId, 'deny');
    await waitFor(() => turnEnds(paneId)[0], 20_000, 'turn.end');
    expect(evOf(paneId, 'tool.end')[0]).toMatchObject({ ok: false });
    await agents.stop(paneId);
  });

  it('approving with the wrong pane or unknown id fails', async () => {
    mode = 'tool';
    const a = newAgentPane();
    const b = newAgentPane();
    await agents.start(a);
    await agents.send(a, 'go');
    const req = await untilApproval(a);
    expect(() => agents.approve(b, req.approvalId, 'allow')).toThrow(/not found/);
    expect(() => agents.approve(a, 'apr_nope', 'allow')).toThrow(/not found/);
    await agents.stop(a); // denies the pending approval
    expect(evOf(a, 'approval.resolved')[0]).toMatchObject({ decision: 'deny' });
  });
});

describe('/control authentication', () => {
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;

  it('accepts only pane tokens, with the right role', async () => {
    mode = 'slow';
    const paneId = newAgentPane('master');
    await agents.start(paneId);
    const paneToken = lastEnv['QUADRO_PANE_TOKEN'] as string;
    expect(paneToken).toBeTruthy();

    const ok = await fetch(url('/control/whoami'), { headers: { authorization: `Bearer ${paneToken}` } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ role: 'master', paneId });

    expect((await fetch(url('/control/whoami'))).status).toBe(401);
    expect((await fetch(url('/control/whoami'), { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    // the UI/daemon token is not a pane capability
    expect((await fetch(url('/control/whoami'), { headers: { authorization: `Bearer ${UI_TOKEN}` } })).status).toBe(401);
    // browsers always send Origin
    const withOrigin = await fetch(url('/control/whoami'), { headers: { authorization: `Bearer ${paneToken}`, origin: 'http://evil.example' } });
    expect(withOrigin.status).toBe(403);
    // a pane token does not open the UI/health API
    expect((await fetch(url('/health'), { headers: { authorization: `Bearer ${paneToken}` } })).status).toBe(401);

    await agents.stop(paneId);
    // revoked once the agent is gone
    const after = await fetch(url('/control/whoami'), { headers: { authorization: `Bearer ${paneToken}` } });
    expect(after.status).toBe(401);
  });

  it('validates the permission body and caps its size', async () => {
    mode = 'slow';
    const paneId = newAgentPane();
    await agents.start(paneId);
    const h = { authorization: `Bearer ${lastEnv['QUADRO_PANE_TOKEN'] as string}`, 'content-type': 'application/json' };
    expect((await fetch(url('/control/permission'), { method: 'POST', headers: h, body: '{"nope":1}' })).status).toBe(400);
    expect((await fetch(url('/control/permission'), { method: 'POST', headers: h, body: 'not json' })).status).toBe(400);
    const big = JSON.stringify({ tool_name: 'Bash', input: { x: 'a'.repeat(300 * 1024) } });
    expect((await fetch(url('/control/permission'), { method: 'POST', headers: h, body: big })).status).toBe(413);
    await agents.stop(paneId);
  });

  it('protected paths: implementer gets Edit(...) rules, a refusal becomes guard.block, release restarts with --resume without it', async () => {
    mode = 'denied';
    const monitor = new GuardMonitor({ store, router, agents, log: nullLogger, groupsFor: () => [{ name: 'testes', paths: ['**/tests/**', '**/*.test.*'] }] });
    try {
      const paneId = newAgentPane('worker');
      await agents.start(paneId);
      expect(lastArgs).toContain('--disallowedTools=Edit(/**/tests/**)');
      expect(lastArgs).toContain('--disallowedTools=Edit(/.github/workflows/**)');
      await agents.send(paneId, 'edit the tests');
      const block = await waitFor(() => evOf(paneId, 'guard.block')[0], 20_000, 'guard.block');
      expect(block).toMatchObject({ type: 'guard.block', rule: 'testes', path: 'tests/billing.test.ts' });
      await waitFor(() => turnEnds(paneId)[0], 20_000, 'turn.end');
      await waitFor(() => agents.state(paneId).status === 'idle', 5000, 'idle');

      monitor.release(paneId, 'testes');
      await waitFor(() => lastArgs.includes('--resume') && !lastArgs.includes('--disallowedTools=Edit(/**/tests/**)'), 10_000, 'restart without the rule');
      expect(lastArgs).toContain('--disallowedTools=Edit(/.github/workflows/**)'); // the other group stays
      const pane = store.panes.get(paneId);
      expect(pane?.kind === 'agent' && pane.config.releasedRules).toEqual(['testes']);
      await agents.stop(paneId);
    } finally {
      monitor.dispose();
    }
  });

  it('read-only workers and leads get no Edit(...) rules', async () => {
    mode = 'simple';
    const project = store.projects.open(projectDir);
    const reviewer = store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 400, h: 300 }, config: { agent: 'claude', role: 'worker', permissionMode: 'ask', workerRole: 'reviewer' } }).id;
    await agents.start(reviewer);
    expect(lastArgs.some((a) => a.includes('Edit('))).toBe(false);
    await agents.stop(reviewer);
    const lead = newAgentPane('master');
    await agents.start(lead);
    expect(lastArgs.some((a) => a.includes('Edit('))).toBe(false);
    await agents.stop(lead);
  });
});
