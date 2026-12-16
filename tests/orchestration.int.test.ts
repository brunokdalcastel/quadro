import { ProjectMemoryService } from '../src/daemon/memory/projectMemory.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentManager } from '../src/daemon/agents/agentManager.js';
import { createControlHandler } from '../src/daemon/control/controlRoutes.js';
import { PaneTokens } from '../src/daemon/control/paneTokens.js';
import { AgyHarness } from '../src/daemon/harnesses/agy/agyHarness.js';
import { ClaudeHarness } from '../src/daemon/harnesses/claude/claudeHarness.js';
import { CodexHarness } from '../src/daemon/harnesses/codex/codexHarness.js';
import { spawnAgent } from '../src/daemon/harnesses/exe.js';
import { nullLogger } from '../src/daemon/log.js';
import { ensureCoordinator } from '../src/daemon/orchestration/coordinator.js';
import { CoordinatorTools, readFollow } from '../src/daemon/orchestration/coordinatorTools.js';
import { LeadEvents } from '../src/daemon/orchestration/leadEvents.js';
import { readLeadQueue } from '../src/daemon/orchestration/leadQueue.js';
import { readPendingConfig, setPendingConfig } from '../src/daemon/orchestration/pendingConfig.js';
import { Orchestrator } from '../src/daemon/orchestration/orchestrator.js';
import { RetryCap } from '../src/daemon/orchestration/retryCap.js';
import { CommandLog } from '../src/daemon/receipts/commandLog.js';
import { Receipts } from '../src/daemon/receipts/receipts.js';
import { TurnFlags } from '../src/daemon/rules/flagTurn.js';
import { resolveRules } from '../src/shared/rules.js';
import { CONNECTOR_TOOL_NAMES, TOOL_NAMES } from '../src/shared/mcpSchemas.js';
import { charterKey, readCharter } from '../src/daemon/orchestration/charters.js';
import { SecretGate } from '../src/daemon/rules/secretGate.js';
import { WaitRegistry } from '../src/daemon/orchestration/waits.js';
import { deletePane } from '../src/daemon/panes/deletePane.js';
import { PtyManager } from '../src/daemon/pty/ptyManager.js';
import { createHttpServer, listenLoopback } from '../src/daemon/server/http.js';
import { RpcRouter } from '../src/daemon/server/rpc.js';
import { openDb } from '../src/daemon/store/db.js';
import { createStore } from '../src/daemon/store/index.js';
import { effectiveContext, type Pane, type Rect } from '../src/shared/types.js';

const root = resolve(import.meta.dirname, '..');
const fakes = { claude: 'fake-claude.mjs', codex: 'fake-codex.mjs', agy: 'fake-agy.mjs' } as const;
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-orch-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-orch-proj-'));
process.env['QUADRO_DATA_DIR'] = dataDir;

const modes: Record<'claude' | 'codex' | 'agy', string> = { claude: 'simple', codex: 'simple', agy: 'simple' };
const store = createStore(openDb(':memory:'));
const router = new RpcRouter(nullLogger);
const tokens = new PaneTokens();
let port = 0;
const topics: { topic: string; data: Record<string, unknown> }[] = [];
router.addConnection({ send: (text) => topics.push(JSON.parse(text) as { topic: string; data: Record<string, unknown> }) });

/** cwd of every fake CLI started, in order (the fakes run where the harness put them). */
const spawnCwds: string[] = [];
function spawnFake(kind: keyof typeof fakes) {
  return (args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) =>
    (spawnCwds.push(o.cwd), spawnAgent)(process.execPath, [join(root, 'tests', 'fakes', fakes[kind]), ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: modes[kind] } });
}

const agents = new AgentManager({
  store,
  router,
  log: nullLogger,
  tokens,
  getUrl: () => `http://127.0.0.1:${port}`,
  mcpEntry: join(root, 'out', 'mcp', 'index.mjs'),
  harnessFactory: (kind) => {
    if (kind === 'claude') return new ClaudeHarness({ spawnOverride: spawnFake('claude') });
    if (kind === 'codex') return new CodexHarness({ spawnOverride: spawnFake('codex') });
    return new AgyHarness({ spawnOverride: spawnFake('agy') });
  },
});
const pty = new PtyManager(
  { onOutput: () => undefined, onExit: () => undefined },
  nullLogger,
);
const waits = new WaitRegistry((id) => ['starting', 'working', 'awaiting_approval'].includes(agents.state(id).status));
const retries = new RetryCap({ store, router, log: nullLogger, rulesFor: () => resolveRules() });
const commandLog = new CommandLog({ store, testCommandsFor: () => ['npm test'] });
const turnFlags = new TurnFlags();
const receipts = new Receipts({ store, agents, log: nullLogger, commands: commandLog, flags: turnFlags });
agents.onEvent((paneId, e, seq) => commandLog.ingest(paneId, e, seq));
agents.onEvent((paneId, e) => receipts.ingest(paneId, e));
const orchestrator = new Orchestrator({ store, router, pty, agents, waits, log: nullLogger, retries, commands: commandLog, flags: turnFlags, charterOf: (id) => readCharter(store, id), secrets: new SecretGate({ store, router, log: nullLogger }), memory: new ProjectMemoryService({ store, router, assertNoSecret: (id, texts) => orchestrator.assertNoSecret(id, texts) }) });
const coordinatorTools = new CoordinatorTools({ store, router, agents, orchestrator, log: nullLogger, models: async () => [] });
const http = createHttpServer({
  token: 'ui-token',
  log: nullLogger,
  startedAt: Date.now(),
  resolvePaneToken: (t) => tokens.resolve(t),
  control: createControlHandler({ agents, log: nullLogger, orchestrator, coordinatorTools }),
});

const project = () => store.projects.open(projectDir);
function newMaster(): string {
  return store.panes.create({
    projectId: project().id,
    kind: 'agent',
    title: 'master',
    rect: { x: 0, y: 0, w: 600, h: 500 },
    config: { agent: 'claude', role: 'master', permissionMode: 'ask' },
  }).id;
}

const mcpClients: Client[] = [];
async function mcpFor(paneId: string, role: 'coordinator' | 'master' | 'worker' = 'master'): Promise<Client> {
  const token = tokens.issue(paneId, role);
  const client = new Client({ name: 'test-master', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'out', 'mcp', 'index.mjs')],
      env: { ...(process.env as Record<string, string>), QUADRO_URL: `http://127.0.0.1:${port}`, QUADRO_PANE_TOKEN: token },
    }),
  );
  mcpClients.push(client);
  return client;
}

interface ToolOut {
  isError: boolean;
  data: any;
  raw: string;
}
async function callTool(c: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolOut> {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const raw = r.content[0]?.text ?? '';
  let data: unknown = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    /* error text */
  }
  return { isError: r.isError === true, data, raw };
}

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

beforeAll(async () => {
  port = await listenLoopback(http);
}, 60_000);

afterAll(async () => {
  for (const c of mcpClients) await c.close().catch(() => undefined);
  await agents.stopAll();
  await pty.closeAll();
  await new Promise<void>((r) => http.close(() => r()));
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

describe('master orchestration over the real MCP server', () => {
  it('registers the orchestration tools only for masters', async () => {
    const m = await mcpFor(newMaster());
    const names = (await m.listTools()).tools.map((t) => t.name);
    expect(names).toContain('spawn_worker');
    expect(names).toContain('wait_for_any');
    expect(names).toContain('permission_prompt');
    expect(names).toHaveLength(TOOL_NAMES.length + 1 + CONNECTOR_TOOL_NAMES.length); // + permission_prompt
    expect(names).toContain('get_team_charter');

    const wPane = store.panes.create({
      projectId: project().id,
      kind: 'agent',
      rect: { x: 0, y: 900, w: 300, h: 300 },
      config: { agent: 'claude', role: 'worker', permissionMode: 'ask' },
    }).id;
    const w = await mcpFor(wPane, 'worker');
    expect((await w.listTools()).tools.map((t) => t.name).sort()).toEqual(['permission_prompt', ...CONNECTOR_TOOL_NAMES].sort());
  });

  it('worker roles: reviewer is read-only, shows in list_workers, and agy cannot take it', async () => {
    const m = await mcpFor(newMaster());
    const bad = await callTool(m, 'spawn_worker', { agent: 'antigravity', role: 'reviewer', prompt: 'review' });
    expect(bad.isError).toBe(true);
    expect(bad.raw).toContain('cannot run read-only workers');
    const ok = await callTool(m, 'spawn_worker', { agent: 'claude', role: 'reviewer', prompt: 'review' });
    expect(ok.isError, ok.raw).toBe(false);
    expect(ok.data.role).toBe('reviewer');
    const plain = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'work' });
    expect(plain.data.role).toBe('implementer');
    const lw = await callTool(m, 'list_workers');
    const byId = new Map(lw.data.workers.map((w: { id: string }) => [w.id, w]));
    expect(byId.get(ok.data.workerId)).toMatchObject({ workerRole: 'reviewer' });
    expect(byId.get(plain.data.workerId)).not.toHaveProperty('workerRole');
    // a worker created before roles existed has no workerRole and still starts
    const pane = store.panes.get(plain.data.workerId) as Pane;
    expect(pane.kind === 'agent' && pane.config.workerRole).toBeFalsy();
  }, 60_000);

  it('team charter: get_team_charter and spawn_worker with a charter role', async () => {
    const leadId = newMaster();
    const m = await mcpFor(leadId);
    const none = await callTool(m, 'get_team_charter');
    expect(none.data.charter).toBeNull();
    store.settings.set(charterKey(leadId), {
      version: 1,
      goal: 'Cobrir faturas com testes',
      dont: ['Não mexer em src/legacy'],
      roles: [{ id: 'rev', title: 'Revisor', workerRole: 'reviewer', output: 'lista de problemas' }],
    });
    const got = await callTool(m, 'get_team_charter');
    expect(got.data.charter.goal).toBe('Cobrir faturas com testes');
    expect(got.data.text).toContain('## Team charter');
    const bad = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'x', roleId: 'nope' });
    expect(bad.isError).toBe(true);
    expect(bad.raw).toContain('the charter has: rev');
    const ok = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'review', roleId: 'rev' });
    expect(ok.isError, ok.raw).toBe(false);
    expect(ok.data).toMatchObject({ role: 'reviewer', roleId: 'rev' });
    const cfg = (store.panes.get(ok.data.workerId) as Extract<Pane, { kind: 'agent' }>).config;
    expect(cfg).toMatchObject({ workerRole: 'reviewer', roleId: 'rev' });
    const first = store.transcript.list(ok.data.workerId, 0, 20).find((i) => i.kind === 'user');
    expect(first?.text).toContain('## Your role: Revisor (rev)');
    expect(first?.text).toContain('- Não mexer em src/legacy');
  }, 60_000);

  it('every worker is asked for a handoff; wait results parse it or flag it missing, with the role contract (0.10)', async () => {
    const leadId = newMaster();
    store.settings.set(charterKey(leadId), { version: 1, goal: 'x', roles: [{ id: 'impl', title: 'Implementador', workerRole: 'implementer', output: 'arquivos alterados' }] });
    const m = await mcpFor(leadId);
    const a = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'fix login [fake:handoff]', roleId: 'impl' });
    const b = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'say hi' });
    expect(a.isError, a.raw).toBe(false);
    const first = store.transcript.list(b.data.workerId, 0, 20).find((i) => i.kind === 'user');
    expect(first?.text).toContain('## Handoff (required)');
    const ra = await callTool(m, 'wait_for_worker', { workerId: a.data.workerId, timeoutMs: 20_000 });
    expect(ra.data.handoff).toEqual({ status: 'partial', delivered: 'src/login.ts', decisions: ['manter a API antiga'], questions: ['posso apagar o arquivo velho?'] });
    expect(ra.data.contractOutput).toBe('arquivos alterados');
    const rb = await callTool(m, 'wait_for_worker', { workerId: b.data.workerId, timeoutMs: 20_000 });
    expect(rb.data.handoffMissing).toBe(true);
    expect(rb.data.contractOutput).toBeUndefined();
  }, 60_000);

  it('refuses a worker over the parallel cap with PARALLEL_CAP (0.10)', async () => {
    const leadId = newMaster();
    store.settings.set(charterKey(leadId), { version: 1, goal: 'x', limits: { maxParallel: 1 } });
    const m = await mcpFor(leadId);
    const a = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'long work [fake:slow]' });
    expect(a.isError, a.raw).toBe(false);
    const b = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'more' });
    expect(b.isError).toBe(true);
    expect(b.raw).toContain('PARALLEL_CAP');
    expect(b.raw).toContain(`#${a.data.number}`);
    const closed = await callTool(m, 'close_worker', { workerId: a.data.workerId });
    expect(closed.isError, closed.raw).toBe(false);
    const c = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'more' });
    expect(c.isError, c.raw).toBe(false);
  }, 60_000);

  it('a lead keeps facts and decisions; new workers get them in front of their first instruction (0.10)', async () => {
    const m = await mcpFor(newMaster());
    const f = await callTool(m, 'remember_fact', { text: 'Os testes rodam com npm test' });
    expect(f.isError, f.raw).toBe(false);
    const d = await callTool(m, 'record_decision', { decision: 'Usar zod 4', why: 'já está no projeto' });
    expect(d.isError, d.raw).toBe(false);
    const r = await callTool(m, 'read_project_memory', {});
    expect(r.data.memory).toContain('Usar zod 4');
    const s = await callTool(m, 'remember_fact', { text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' });
    expect(s.raw).toContain('SECRET_IN_PROMPT');
    const w = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'work' });
    const lean = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'work', memory: 'none' });
    const first = (id: string) => store.transcript.list(id, 0, 20).find((i) => i.kind === 'user')?.text ?? '';
    expect(first(w.data.workerId)).toContain('## Project memory');
    expect(first(w.data.workerId)).toContain('Os testes rodam com npm test');
    expect(first(lean.data.workerId)).not.toContain('## Project memory');
  }, 60_000);

  it('refuses a prompt that carries a secret with SECRET_IN_PROMPT', async () => {
    const m = await mcpFor(newMaster());
    const r = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'use AKIAIOSFODNN7EXAMPLE to deploy' });
    expect(r.isError).toBe(true);
    expect(r.raw).toContain('SECRET_IN_PROMPT');
    expect(r.raw).not.toContain('IOSFODNN7');
  }, 60_000);

  it('workers start lean; fullContext: true makes a full worker', async () => {
    const m = await mcpFor(newMaster());
    const lean = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'work' });
    const full = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'work', fullContext: true });
    expect(lean.isError, lean.raw).toBe(false);
    expect(full.isError, full.raw).toBe(false);
    const cfg = (id: string) => (store.panes.get(id) as Extract<Pane, { kind: 'agent' }>).config;
    expect(cfg(lean.data.workerId).context).toBeUndefined();
    expect(effectiveContext(cfg(lean.data.workerId))).toBe('lean');
    expect(cfg(full.data.workerId).context).toBe('full');
    expect(cfg(full.data.workerId).role).toBe('worker');
  }, 60_000);

  it('spawns claude, codex and agy workers, waits for the first and reads the results', async () => {
    const masterId = newMaster();
    const m = await mcpFor(masterId);
    const spawned = [] as { workerId: string; number: number }[];
    for (const agent of ['claude', 'codex', 'antigravity']) {
      const r = await callTool(m, 'spawn_worker', { agent, prompt: `hello from ${agent}` });
      expect(r.isError, r.raw).toBe(false);
      spawned.push(r.data);
    }
    expect(new Set(spawned.map((s) => s.workerId)).size).toBe(3);

    const panes = spawned.map((s) => store.panes.get(s.workerId) as Pane);
    expect(panes.map((p) => p.kind === 'agent' && p.config.agent)).toEqual(['claude', 'codex', 'antigravity']);
    for (const p of panes) {
      expect(p.ownerPaneId).toBe(masterId);
      expect(p.kind === 'agent' && p.config.role).toBe('worker');
    }
    const master = store.panes.get(masterId) as Pane;
    for (let i = 0; i < panes.length; i++) {
      expect(overlap((panes[i] as Pane).rect, master.rect)).toBe(false);
      for (let j = i + 1; j < panes.length; j++) expect(overlap((panes[i] as Pane).rect, (panes[j] as Pane).rect)).toBe(false);
    }
    expect(topics.filter((t) => t.topic === 'pane.created' && panes.some((p) => p.id === t.data['id']))).toHaveLength(3);

    const pending = new Set(spawned.map((s) => s.workerId));
    while (pending.size > 0) {
      const r = await callTool(m, 'wait_for_any', { ids: [...pending], timeoutMs: 20_000 });
      expect(r.isError, r.raw).toBe(false);
      expect(r.data.timedOut).toBeUndefined();
      expect(pending.has(r.data.workerId)).toBe(true);
      expect(r.data.status).toBe('idle');
      expect(r.data.lastText.length).toBeGreaterThan(0);
      pending.delete(r.data.workerId);

      const out = await callTool(m, 'read_worker_output', { workerId: r.data.workerId });
      expect(out.data.items.map((i: { kind: string }) => i.kind)).toContain('turn.end');
      expect(out.data.items[0]).toMatchObject({ kind: 'user' });
      // cursor continues from where it stopped
      const again = await callTool(m, 'read_worker_output', { workerId: r.data.workerId, sinceCursor: out.data.nextCursor });
      expect(again.data.items).toEqual([]);
    }

    // the numbers work as references too, and list_workers shows all three idle
    const lw = await callTool(m, 'list_workers');
    expect(lw.data.workers).toHaveLength(3);
    expect(lw.data.workers.every((w: { status: string; unread: boolean }) => w.status === 'idle' && !w.unread)).toBe(true);
    const viaNumber = await callTool(m, 'read_worker_output', { workerId: String(spawned[0]?.number) });
    expect(viaNumber.isError).toBe(false);

    // a follow-up goes through once the worker is idle
    const send = await callTool(m, 'send_to_worker', { workerId: spawned[0]?.workerId, message: 'again' });
    expect(send.isError, send.raw).toBe(false);
    const done = await callTool(m, 'wait_for_worker', { workerId: spawned[0]?.workerId, timeoutMs: 20_000 });
    expect(done.data.status).toBe('idle');
    expect(done.data.timedOut).toBeUndefined();
  }, 90_000);

  it('command receipt: wait_for_worker carries the commands, and the lead gets a receipt item after its turn', async () => {
    modes.claude = 'bash';
    try {
      const masterId = newMaster();
      const m = await mcpFor(masterId);
      const spawned = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'run the tests' });
      expect(spawned.isError, spawned.raw).toBe(false);
      const done = await callTool(m, 'wait_for_worker', { workerId: spawned.data.workerId, timeoutMs: 20_000 });
      expect(done.isError, done.raw).toBe(false);
      expect(done.data.commands).toHaveLength(1);
      expect(done.data.commands[0]).toMatchObject({ command: 'npm test', ok: false, exitCode: 3 });
      expect(done.data.commands[0].tail).toContain('FAIL one test');

      // the lead runs its own turn (the fake runs the same failing command) and the receipt follows it
      await agents.start(masterId);
      await agents.send(masterId, 'check it');
      const deadline = Date.now() + 20_000;
      let row: { kind: string; text: string; meta?: unknown } | undefined;
      while (!row && Date.now() < deadline) {
        row = store.transcript.list(masterId, 0, 200).find((r) => r.kind === 'receipt');
        if (!row) await new Promise((r) => setTimeout(r, 50));
      }
      expect(row, 'receipt row').toBeDefined();
      const items = store.transcript.list(masterId, 0, 200);
      expect(items.findIndex((r) => r.kind === 'receipt')).toBeGreaterThan(items.findIndex((r) => r.kind === 'turn.end'));
      expect(row?.text).toBe('Recibo: 1 comando, 1 falhou');
      expect((row?.meta as { commands: { exitCode: number; test: boolean; seq?: number }[] }).commands[0]).toMatchObject({ exitCode: 3, test: true });
      expect((row?.meta as { commands: { seq?: number }[] }).commands[0]?.seq).toBeTypeOf('number');
    } finally {
      modes.claude = 'simple';
    }
  }, 60_000);

  it('a turn with no command leaves no receipt', async () => {
    const masterId = newMaster();
    await agents.start(masterId);
    await agents.send(masterId, 'hello');
    const deadline = Date.now() + 20_000;
    while (!store.transcript.list(masterId, 0, 200).some((r) => r.kind === 'turn.end') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 100));
    expect(store.transcript.list(masterId, 0, 200).some((r) => r.kind === 'receipt')).toBe(false);
  }, 60_000);

  it('wait_for_worker times out without error, BUSY blocks send, interrupt ends the turn', async () => {
    modes.claude = 'slow';
    const m = await mcpFor(newMaster());
    const sp = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'take your time' });
    modes.claude = 'simple';
    const id = sp.data.workerId as string;

    const w = await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 400 });
    expect(w.isError).toBe(false);
    expect(w.data.timedOut).toBe(true);
    expect(w.data.status).toBe('working');

    const busy = await callTool(m, 'send_to_worker', { workerId: id, message: 'too soon' });
    expect(busy.isError).toBe(true);
    expect(busy.raw).toMatch(/BUSY|still working/);

    expect((await callTool(m, 'interrupt_worker', { workerId: id })).isError).toBe(false);
    const after = await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });
    expect(after.data.timedOut).toBeUndefined();
    expect(after.data.status).toBe('idle');
  }, 60_000);

  it('refuses the 4th correction (RETRY_CAP), refuses close_worker, and a release lets it go on', async () => {
    const m = await mcpFor(newMaster());
    const sp = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'first' });
    expect(sp.data.retryCap).toBe(3);
    const id = sp.data.workerId as string;
    await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });
    const notifiesBefore = topics.filter((t) => t.topic === 'notify' && t.data['paneId'] === id).length;

    for (let i = 1; i <= 3; i++) {
      const r = await callTool(m, 'send_to_worker', { workerId: id, message: `fix ${i}` });
      expect(r.isError, r.raw).toBe(false);
      await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });
    }
    const fourth = await callTool(m, 'send_to_worker', { workerId: id, message: 'fix 4' });
    expect(fourth.isError).toBe(true);
    expect(fourth.raw).toMatch(/cap|RETRY_CAP/);
    const again = await callTool(m, 'send_to_worker', { workerId: id, message: 'fix 4 again' });
    expect(again.isError).toBe(true);

    const close = await callTool(m, 'close_worker', { workerId: id });
    expect(close.isError).toBe(true);
    expect(store.panes.get(id)).toBeDefined();

    // the user is told once, with a button
    const notifies = topics.filter((t) => t.topic === 'notify' && t.data['paneId'] === id);
    expect(notifies.length - notifiesBefore).toBe(1);
    expect(notifies.at(-1)?.data['action']).toMatchObject({ method: 'worker.releaseRetry', paneId: id });

    expect(retries.state(id).retry).toEqual({ count: 3, cap: 3, capped: true });
    retries.release(id);
    const fifth = await callTool(m, 'send_to_worker', { workerId: id, message: 'fix 5' });
    expect(fifth.isError, fifth.raw).toBe(false);
    await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });
    expect((await callTool(m, 'close_worker', { workerId: id })).isError).toBe(false);
  }, 90_000);

  it('a worker token cannot call orchestration tools (403)', async () => {
    const wPane = store.panes.create({
      projectId: project().id,
      kind: 'agent',
      rect: { x: 0, y: 2000, w: 300, h: 300 },
      config: { agent: 'claude', role: 'worker', permissionMode: 'ask' },
    }).id;
    const token = tokens.issue(wPane, 'worker');
    const res = await fetch(`http://127.0.0.1:${port}/control/tool/spawn_worker`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ agent: 'claude', prompt: 'nope' }),
    });
    expect(res.status).toBe(403);
    expect(store.panes.listByProject(project().id).filter((p) => p.ownerPaneId === wPane)).toHaveLength(0);

    // the UI token is not a pane token either
    const ui = await fetch(`http://127.0.0.1:${port}/control/tool/list_panes`, { method: 'POST', headers: { authorization: 'Bearer ui-token' }, body: '{}' });
    expect(ui.status).toBe(401);
  });

  it('a master cannot control or close another master\'s panes, but can read them', async () => {
    const a = await mcpFor(newMaster());
    const b = await mcpFor(newMaster());
    const sp = await callTool(a, 'spawn_worker', { agent: 'claude', prompt: 'mine' });
    const id = sp.data.workerId as string;
    await callTool(a, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });

    for (const [tool, args] of [
      ['send_to_worker', { workerId: id, message: 'hijack' }],
      ['interrupt_worker', { workerId: id }],
      ['close_worker', { workerId: id }],
      ['read_worker_output', { workerId: id }],
    ] as const) {
      const r = await callTool(b, tool, args);
      expect(r.isError, tool).toBe(true);
      expect(r.raw, tool).toMatch(/not created by you/);
    }
    expect(store.panes.get(id)).toBeDefined();

    const read = await callTool(b, 'read_pane', { paneId: id });
    expect(read.isError).toBe(false);
    expect(read.data.kind).toBe('agent');
    const listed = await callTool(b, 'list_panes');
    expect(listed.data.panes.some((p: { id: string }) => p.id === id)).toBe(true);
  }, 60_000);

  it('validates inputs again in the daemon', async () => {
    const m = await mcpFor(newMaster());
    const r = await callTool(m, 'wait_for_terminal_pattern', { terminalId: 'x', regex: 'a'.repeat(201) });
    expect(r.isError).toBe(true);

    const masterId = newMaster();
    const token = tokens.issue(masterId, 'master');
    const raw = await fetch(`http://127.0.0.1:${port}/control/tool/spawn_worker`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ agent: 'not-an-agent', prompt: 'x' }),
    });
    expect(raw.status).toBe(400);
    const unknown = await fetch(`http://127.0.0.1:${port}/control/tool/rm_rf`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' });
    expect(unknown.status).toBe(404);
  });

  it('creates notes, notifies the user and closes workers', async () => {
    const masterId = newMaster();
    const m = await mcpFor(masterId);
    const note = await callTool(m, 'create_note', { title: 'Result', body: '# done' });
    expect(note.isError, note.raw).toBe(false);
    const notePane = store.panes.get(note.data.noteId) as Pane;
    expect(notePane).toMatchObject({ kind: 'note', title: 'Result', ownerPaneId: masterId });
    expect(store.notes.get(notePane.id).body).toBe('# done');
    const read = await callTool(m, 'read_pane', { paneId: notePane.id });
    expect(read.data.text).toBe('# done');
    expect(topics.some((t) => t.topic === 'link.activity' && t.data['from'] === masterId && t.data['to'] === notePane.id && t.data['action'] === 'read_pane')).toBe(true);

    topics.length = 0;
    await callTool(m, 'notify_user', { message: 'all good' });
    expect(topics.find((t) => t.topic === 'notify')?.data).toMatchObject({ message: 'all good', paneId: masterId });

    const sp = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'bye' });
    const id = sp.data.workerId as string;
    await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });
    expect(topics.some((t) => t.topic === 'link.activity' && t.data['from'] === masterId && t.data['to'] === id && t.data['action'] === 'wait_for_worker')).toBe(true);
    const closed = await callTool(m, 'close_worker', { workerId: id });
    expect(closed.data.closed).toBe(true);
    expect(store.panes.get(id)).toBeUndefined();
    expect(topics.some((t) => t.topic === 'pane.deleted' && t.data['id'] === id)).toBe(true);
  }, 60_000);

  it('runs a terminal: spawn, wait for a pattern, read, close', async () => {
    const masterId = newMaster();
    const m = await mcpFor(masterId);
    const t = await callTool(m, 'spawn_terminal', { command: "Write-Output ('quadro-' + (40+2))" });
    expect(t.isError, t.raw).toBe(false);
    const id = t.data.terminalId as string;
    expect(store.panes.get(id)).toMatchObject({ kind: 'terminal', ownerPaneId: masterId });

    const w = await callTool(m, 'wait_for_terminal_pattern', { terminalId: id, regex: 'quadro-42', timeoutMs: 20_000 });
    expect(w.data.matched, w.raw).toBe(true);
    const out = await callTool(m, 'read_terminal_output', { terminalId: id });
    expect(out.data.text).toContain('quadro-42');
    expect(Buffer.byteLength(out.raw)).toBeLessThan(80 * 1024);

    const miss = await callTool(m, 'wait_for_terminal_pattern', { terminalId: id, regex: 'never-printed-xyz', timeoutMs: 300 });
    expect(miss.data).toMatchObject({ matched: false, timedOut: true });

    expect((await callTool(m, 'spawn_terminal', { cwd: '..\\..' })).isError).toBe(true); // outside the project
    expect((await callTool(m, 'close_terminal', { terminalId: id })).data.closed).toBe(true);
    expect(store.panes.get(id)).toBeUndefined();
  }, 60_000);

  it('workers survive their master and become standalone', async () => {
    const masterId = newMaster();
    const m = await mcpFor(masterId);
    const sp = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'stay' });
    const id = sp.data.workerId as string;
    await callTool(m, 'wait_for_worker', { workerId: id, timeoutMs: 20_000 });

    topics.length = 0;
    await deletePane({ store, router, pty, agents, onClosed: (p) => waits.markClosed(p) }, masterId);
    const w = store.panes.get(id) as Pane;
    expect(w.kind === 'agent' && w.config.role).toBe('solo');
    expect(agents.isRunning(id)).toBe(true);
    expect(topics.some((t) => t.topic === 'notify' && String(t.data['message']).includes('1 worker'))).toBe(true);
  }, 60_000);
  it('swaps the coordinator CLI keeping its team, and hands over to the new agent', async () => {
    const masterId = newMaster();
    const m = await mcpFor(masterId);
    const sp = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'stay on the team' });
    const workerId = sp.data.workerId as string;
    await agents.start(masterId);
    store.panes.update(masterId, { config: { agent: 'claude', role: 'master', permissionMode: 'ask', sessionId: 'old-claude-session' } });

    topics.length = 0;
    const updated = await agents.switchAgent(masterId, 'codex', undefined);
    expect(updated.kind === 'agent' && updated.config.agent).toBe('codex');
    const after = store.panes.get(masterId) as Extract<Pane, { kind: 'agent' }>;
    expect(after.config.agent).toBe('codex');
    expect(after.config.role).toBe('master');
    expect(after.config.sessionId).not.toBe('old-claude-session'); // the old CLI session cannot be resumed by another CLI
    expect(agents.isRunning(masterId)).toBe(true);
    expect(store.panes.get(workerId)?.ownerPaneId).toBe(masterId); // the team stays linked
    expect(topics.some((t) => t.topic === 'pane.updated' && t.data['id'] === masterId)).toBe(true);
    const note = store.transcript.listBefore(masterId, undefined, 20).find((i) => i.text.includes('LLM trocado'));
    expect(note?.text).toContain('claude → codex');
  }, 60_000);
});

describe('project coordinator over the real MCP server', () => {
  it('registers only the coordinator tools for the coordinator, and refuses them to masters', async () => {
    const coord = ensureCoordinator({ store, router, agents }, project().id);
    const c = await mcpFor(coord.id, 'coordinator');
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toContain('create_team_lead');
    expect(names).toContain('suggest_next_actions');
    expect(names).not.toContain('spawn_worker');
    expect(names).toContain('remember_fact'); // project memory (0.10)
    expect(names).toHaveLength(18 + CONNECTOR_TOOL_NAMES.length); // 17 tools + permission_prompt + connector gateway

    const m = await mcpFor(newMaster());
    expect((await m.listTools()).tools.map((t) => t.name)).not.toContain('create_team_lead');
    const res = await fetch(`http://127.0.0.1:${port}/control/tool/create_team_lead`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.issue(newMaster(), 'master')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'x' }),
    });
    expect(res.status).toBe(403);
  });

  it('creates two team leads, follows both and the first messages reach them', async () => {
    const pid = project().id;
    const coord = ensureCoordinator({ store, router, agents }, pid);
    const c = await mcpFor(coord.id, 'coordinator');
    const leads = [] as { leadId: string; number: number; delivered: boolean; rect: Rect }[];
    for (const agent of ['claude', 'codex']) {
      const r = await callTool(c, 'create_team_lead', { prompt: `team for ${agent}`, agent, title: `Time ${agent}` });
      expect(r.isError, r.raw).toBe(false);
      expect(r.data.delivered).toBe(true);
      leads.push(r.data);
    }
    expect(overlap(leads[0]!.rect, leads[1]!.rect)).toBe(false);
    for (const l of leads) {
      const p = store.panes.get(l.leadId) as Pane;
      expect(p.kind === 'agent' && p.config.role).toBe('master');
      expect(p.hidden).toBeFalsy();
    }

    const sub = await callTool(c, 'subscribe_pane_events', { paneIds: leads.map((l) => l.leadId) });
    expect(sub.data.following).toEqual(leads.map((l) => l.number));
    expect(readFollow(store, pid).paneIds).toEqual(leads.map((l) => l.leadId));

    // both leads finish their first turn; list_teams then shows them idle
    for (const l of leads) await waits.waitForTurnEnd(l.leadId, 20_000);
    const teams = await callTool(c, 'list_teams');
    const mine = teams.data.teams.filter((t: { id: string }) => leads.some((l) => l.leadId === t.id));
    expect(mine.map((t: { status: string }) => t.status)).toEqual(['idle', 'idle']);

    // a message to an idle lead goes straight through
    const sent = await callTool(c, 'send_message', { leadId: String(leads[0]!.number), message: 'next step' });
    expect(sent.data).toMatchObject({ sent: true });

    const read = await callTool(c, 'read_pane', { paneId: leads[1]!.leadId });
    expect(read.data.items.map((i: { kind: string }) => i.kind)).toContain('turn.end');
  }, 60_000);

  it('lead events reach the coordinator as one leadStatus message; a busy lead gets the queued message later', async () => {
    // Own project; tools called in-process: starting the coordinator for real issues it a new MCP token.
    const dir = mkdtempSync(join(tmpdir(), 'quadro-orch-ev-'));
    const pid = store.projects.open(dir).id;
    const coord = ensureCoordinator({ store, router, agents }, pid);
    const caller = { paneId: coord.id, role: 'coordinator' as const };
    const callTool = async (_c: unknown, name: string, args: Record<string, unknown>) => {
      try {
        return { isError: false, data: (await coordinatorTools.call(name, caller, args)) as any, raw: '' };
      } catch (e) {
        return { isError: true, data: undefined, raw: String(e) };
      }
    };
    const c = undefined;
    const leadEvents = new LeadEvents({ store, agents, log: nullLogger, windowMs: 300 });
    const created = await callTool(c, 'create_team_lead', { prompt: 'first brief', agent: 'claude', title: 'Time eventos' });
    expect(created.isError, created.raw).toBe(false);
    const leadId = created.data.leadId as string;
    await callTool(c, 'subscribe_pane_events', { paneIds: [leadId] });
    await waits.waitForTurnEnd(leadId, 20_000);

    // a message to the working lead is queued (persisted) and delivered when its turn ends
    const sent = await callTool(c, 'send_message', { leadId, message: 'step two' });
    expect(sent.data.sent).toBe(true);
    const queued = await callTool(c, 'send_message', { leadId, message: 'step three' });
    expect(queued.data).toMatchObject({ queued: true, position: 1 });
    expect(readLeadQueue(store.settings, pid)[leadId]).toEqual(['step three']);

    // the coordinator receives the lead's turn(s) as automatic messages, never as user messages
    const deadline = Date.now() + 20_000;
    const leadUsers = () => store.transcript.listBefore(leadId, undefined, 200).filter((i) => i.kind === 'user').map((i) => i.text);
    const coordItems = () => store.transcript.listBefore(coord.id, undefined, 200);
    while (Date.now() < deadline && !(leadUsers().includes('step three') && coordItems().some((i) => i.kind === 'leadStatus') && agents.state(coord.id).status === 'idle' && agents.state(leadId).status === 'idle')) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(leadUsers()).toEqual(['first brief', 'step two', 'step three']);
    expect(readLeadQueue(store.settings, pid)[leadId]).toBeUndefined();
    const status = coordItems().filter((i) => i.kind === 'leadStatus');
    expect(status.length).toBeGreaterThan(0);
    const meta = status[0]!.meta as { events: { paneId: string; kind: string }[] };
    expect(meta.events.every((e) => e.paneId === leadId)).toBe(true);
    expect(meta.events.map((e) => e.kind)).toContain('turn');
    expect(status[0]!.text).toContain(`[[painel:${created.data.number}]]`);
    expect(coordItems().some((i) => i.kind === 'user' && i.text.includes('[Quadro] Automatic status'))).toBe(false);
    // the automatic message started a turn of the coordinator
    expect(coordItems().some((i) => i.kind === 'turn.end')).toBe(true);
    leadEvents.dispose();
    await agents.stop(coord.id);
    await agents.stop(leadId);
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});

describe('isolated workers and persisted lead config', () => {
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

  it('spawn_worker {isolate} runs the worker in its own worktree; close_worker keeps a dirty one', async () => {
    const base = mkdtempSync(join(tmpdir(), 'quadro-orch-git-'));
    const repo = join(base, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { windowsHide: true });
    git(repo, 'config', 'user.email', 'test@example.invalid');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    const pid = store.projects.open(repo).id;
    const masterId = store.panes.create({ projectId: pid, kind: 'agent', title: 'lead', rect: { x: 0, y: 0, w: 600, h: 500 }, config: { agent: 'claude', role: 'master', permissionMode: 'ask' } }).id;
    const m = await mcpFor(masterId);

    const before = spawnCwds.length;
    const r = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'edit things', title: 'Feature X', isolate: true });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data.branch).toMatch(/^quadro\/\d+-feature-x$/);
    const wt = (store.panes.get(r.data.workerId) as Extract<Pane, { kind: 'agent' }>).config.worktree!;
    expect(wt.path).toBe(r.data.worktree);
    expect(spawnCwds.slice(before)).toContain(wt.path);
    expect(existsSync(join(wt.path, 'a.txt'))).toBe(true);
    const first = store.transcript.listBefore(r.data.workerId, undefined, 50).find((i) => i.kind === 'user');
    expect(first?.text).toContain(`separate git worktree at ${wt.path}`);

    const lw = await callTool(m, 'list_workers');
    expect(lw.data.workers.find((w: { id: string }) => w.id === r.data.workerId)).toMatchObject({ worktree: wt.path, branch: wt.branch, base: wt.base });

    // a terminal can be opened inside the worker's worktree
    const t = await callTool(m, 'spawn_terminal', { cwd: wt.path });
    expect(t.isError, t.raw).toBe(false);
    await callTool(m, 'close_terminal', { terminalId: t.data.terminalId });

    await waits.waitForTurnEnd(r.data.workerId, 20_000);
    writeFileSync(join(wt.path, 'dirty.txt'), 'x');
    const closed = await callTool(m, 'close_worker', { workerId: r.data.workerId });
    expect(closed.data).toMatchObject({ closed: true, kept: wt.path, branch: wt.branch });
    expect(store.panes.get(r.data.workerId)).toBeUndefined();
    expect(existsSync(join(wt.path, 'dirty.txt'))).toBe(true);
    expect(git(repo, 'branch', '--list', wt.branch)).toContain(wt.branch);

    // a clean isolated worker is removed with its branch
    const r2 = await callTool(m, 'spawn_worker', { agent: 'codex', prompt: 'look', title: 'clean', isolate: true });
    expect(r2.isError, r2.raw).toBe(false);
    await waits.waitForTurnEnd(r2.data.workerId, 20_000);
    const closed2 = await callTool(m, 'close_worker', { workerId: r2.data.workerId });
    expect(closed2.data.kept).toBeUndefined();
    expect(existsSync(r2.data.worktree)).toBe(false);

    git(repo, 'worktree', 'remove', '--force', wt.path);
    rmSync(base, { recursive: true, force: true });
  }, 60_000);

  it('spawn_worker {isolate} fails clearly outside a git repository', async () => {
    const m = await mcpFor(newMaster());
    const r = await callTool(m, 'spawn_worker', { agent: 'claude', prompt: 'x', isolate: true });
    expect(r.isError).toBe(true);
    expect(r.raw).toContain('not a git repository');
  });

  it('RF6: the pending config of a busy lead is kept in settings and applied once the lead is idle again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quadro-orch-cfg-'));
    const pid = store.projects.open(dir).id;
    const coord = ensureCoordinator({ store, router, agents }, pid);
    const caller = { paneId: coord.id, role: 'coordinator' as const };
    const call = async (name: string, args: Record<string, unknown>) => (await coordinatorTools.call(name, caller, args)) as any;
    const created = await call('create_team_lead', { prompt: 'first', agent: 'claude', title: 'Time cfg' });
    const leadId = created.leadId as string;
    await waits.waitForTurnEnd(leadId, 20_000);
    const agentOf = () => (store.panes.get(leadId) as Extract<Pane, { kind: 'agent' }>).config.agent;
    const until = async (ok: () => boolean) => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !ok()) await new Promise((r) => setTimeout(r, 50));
    };

    // busy lead: the change waits in settings and is applied when the turn ends
    await call('send_message', { leadId, message: 'second' });
    expect(await call('configure_team_lead', { leadId, agent: 'codex' })).toMatchObject({ pending: true });
    expect(readPendingConfig(store.settings, pid, leadId)).toEqual({ agent: 'codex' });
    await until(() => agentOf() === 'codex');
    expect(agentOf()).toBe('codex');
    expect(readPendingConfig(store.settings, pid, leadId)).toBeUndefined();

    // after a daemon restart only settings remain: a change left there by the previous daemon is applied too
    await until(() => agents.state(leadId).status === 'idle');
    setPendingConfig(store.settings, pid, leadId, { agent: 'claude' });
    await agents.send(leadId, 'third');
    await until(() => agentOf() === 'claude');
    expect(agentOf()).toBe('claude');
    expect(readPendingConfig(store.settings, pid, leadId)).toBeUndefined();
    await agents.stop(leadId);
    await agents.stop(coord.id);
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
