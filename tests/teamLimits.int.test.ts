// B3/B4 with the real AgentManager, harness and fake Claude: a quota report over the team limit holds the next
// message, team.release delivers it; a turn ending on the usage limit reaches the coordinator as a `quota` event.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentManager } from '../src/daemon/agents/agentManager.js';
import { PaneTokens } from '../src/daemon/control/paneTokens.js';
import { ClaudeHarness } from '../src/daemon/harnesses/claude/claudeHarness.js';
import { spawnAgent } from '../src/daemon/harnesses/exe.js';
import { registerHandlers } from '../src/daemon/handlers.js';
import { nullLogger } from '../src/daemon/log.js';
import { ensureCoordinator } from '../src/daemon/orchestration/coordinator.js';
import { writeFollow } from '../src/daemon/orchestration/coordinatorTools.js';
import { LeadEvents } from '../src/daemon/orchestration/leadEvents.js';
import { TeamLimitGuard } from '../src/daemon/orchestration/teamLimits.js';
import { PtyManager } from '../src/daemon/pty/ptyManager.js';
import { RpcRouter } from '../src/daemon/server/rpc.js';
import { openDb } from '../src/daemon/store/db.js';
import { createStore } from '../src/daemon/store/index.js';
import { UsageService } from '../src/daemon/usage/usageService.js';

const root = resolve(import.meta.dirname, '..');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-tl-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-tl-proj-'));
process.env['QUADRO_DATA_DIR'] = dataDir;

const store = createStore(openDb(':memory:'));
const router = new RpcRouter(nullLogger);
const topics: { topic: string; data: Record<string, unknown> }[] = [];
router.addConnection({ send: (t) => topics.push(JSON.parse(t) as { topic: string; data: Record<string, unknown> }) });
const agents = new AgentManager({
  store,
  router,
  log: nullLogger,
  tokens: new PaneTokens(),
  getUrl: () => 'http://127.0.0.1:1',
  mcpEntry: join(root, 'out', 'mcp', 'index.mjs'),
  harnessFactory: () =>
    new ClaudeHarness({
      spawnOverride: (args, o) => spawnAgent(process.execPath, [join(root, 'tests', 'fakes', 'fake-claude.mjs'), ...args], { cwd: o.cwd, env: o.env }),
    }),
});
const usage = new UsageService({ store, router, log: nullLogger });
agents.onEvent((id, e) => usage.ingest(id, e));
let leadEvents: LeadEvents;
const guard = new TeamLimitGuard({ store, router, agents, usage, log: nullLogger, report: (p, ev) => leadEvents.report(p, ev) });
leadEvents = new LeadEvents({ store, agents, log: nullLogger, windowMs: 50, isHeld: (id) => guard.isHeld(id) });
usage.onUpdate(() => guard.evaluateAll());
const pty = new PtyManager({ onOutput: () => undefined, onExit: () => undefined }, nullLogger);
registerHandlers({ router, store, pty, agents, usage, guard, startedAt: Date.now(), requestShutdown: () => undefined });

let rid = 0;
async function rpc(method: string, params: unknown): Promise<any> {
  const r = (await router.handle(JSON.stringify({ t: 'req', id: ++rid, method, params }))) as { ok: boolean; result?: unknown; error?: { message: string } };
  if (!r.ok) throw new Error(`${method}: ${r.error?.message}`);
  return r.result;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 15_000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(25);
  }
}
const items = (paneId: string) => store.transcript.listBefore(paneId, undefined, 200);
const idle = (paneId: string) => agents.state(paneId).status === 'idle';

let projectId = '';
let lead = '';
beforeAll(async () => {
  projectId = store.projects.open(projectDir).id;
  lead = store.panes.create({ projectId, kind: 'agent', title: 'Lead', rect: { x: 0, y: 0, w: 600, h: 500 }, config: { agent: 'claude', role: 'master', permissionMode: 'auto' } }).id;
  await agents.start(lead);
});

afterAll(async () => {
  leadEvents.dispose();
  guard.dispose();
  await agents.stopAll();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

describe('team quota limit (B3)', () => {
  it('a quota report over the limit holds the next message; team.release delivers it', async () => {
    await rpc('team.setLimit', { paneId: lead, limit: { agent: 'claude', windowId: 'five_hour', threshold: 0.8 } });
    expect(await rpc('agent.send', { paneId: lead, text: 'go [fake:quota]' })).toEqual({});
    await until(() => guard.isHeld(lead), 15_000, 'held after the 95% report');
    await until(() => idle(lead), 15_000, 'turn in progress finished normally');
    expect(items(lead).some((i) => i.kind === 'text' && i.text === 'Working near the limit.')).toBe(true);
    expect(topics.some((t) => t.topic === 'notify' && String(t.data['message']).includes('pausado pelo limite'))).toBe(true);
    expect(items(lead).some((i) => i.kind === 'leadStatus' && i.text.includes('Time pausado pelo limite'))).toBe(true);

    const userItems = () => items(lead).filter((i) => i.kind === 'user').length;
    const before = userItems();
    expect(await rpc('agent.send', { paneId: lead, text: 'next step' })).toEqual({ held: true, position: 1 });
    expect((await rpc('team.get', { paneId: lead })).queued.map((m: { text: string }) => m.text)).toEqual(['next step']);
    await sleep(300);
    expect(userItems()).toBe(before); // nothing reached the agent

    const info = await rpc('team.release', { paneId: lead });
    expect(info.hold).toMatchObject({ held: false, released: { until: expect.any(Number) } });
    await until(() => items(lead).some((i) => i.kind === 'user' && i.text === 'next step'), 15_000, 'held message delivered');
    await until(() => idle(lead), 15_000, 'delivered turn finished');
    expect((await rpc('team.get', { paneId: lead })).queued).toEqual([]);
    // Same window still at 95%: the release holds.
    expect(guard.isHeld(lead)).toBe(false);
    await rpc('team.setLimit', { paneId: lead, limit: null });
  });
});

describe('quota error event (B4)', () => {
  it('a turn that ends on the usage limit is a quota error and the coordinator gets a quota event', async () => {
    const coord = ensureCoordinator({ store, router, agents }, projectId);
    writeFollow(store, projectId, { all: true, paneIds: [] });
    await agents.start(coord.id);
    await rpc('agent.send', { paneId: lead, text: 'more [fake:quotaerr]' });
    await until(() => items(lead).some((i) => i.kind === 'error' && (i.meta as { reason?: string } | undefined)?.reason === 'quota'), 15_000, 'quota error item');
    const err = items(lead).find((i) => i.kind === 'error' && (i.meta as { reason?: string } | undefined)?.reason === 'quota');
    expect((err?.meta as { resetsAt?: number }).resetsAt).toBeGreaterThan(Date.now() / 1000);
    await until(() => items(coord.id).some((i) => i.kind === 'leadStatus' && i.text.includes('hit the Claude usage limit')), 15_000, 'quota event for the coordinator');
    const msg = items(coord.id).find((i) => i.kind === 'leadStatus' && i.text.includes('hit the Claude usage limit'));
    expect(msg?.text).toContain('Quadro will not switch CLIs on its own.');
  });
});
