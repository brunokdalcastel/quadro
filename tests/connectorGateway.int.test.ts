// Connector gateway (0.11, Phase 3): the real `quadro` MCP shim → /control/connectors/* → ConnectorService →
// ConnectorHub → a real stdio MCP server (tests/fixtures/fake-mcp-server.mjs).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentManager } from '../src/daemon/agents/agentManager.js';
import { ConnectorHub } from '../src/daemon/connectors/hub.js';
import { ConnectorService } from '../src/daemon/connectors/service.js';
import { createMemoryVault } from '../src/daemon/connectors/vault.js';
import { createControlHandler } from '../src/daemon/control/controlRoutes.js';
import { PaneTokens } from '../src/daemon/control/paneTokens.js';
import { ClaudeHarness } from '../src/daemon/harnesses/claude/claudeHarness.js';
import { spawnAgent } from '../src/daemon/harnesses/exe.js';
import { nullLogger } from '../src/daemon/log.js';
import { createHttpServer, listenLoopback } from '../src/daemon/server/http.js';
import { RpcRouter } from '../src/daemon/server/rpc.js';
import { openDb } from '../src/daemon/store/db.js';
import { createStore } from '../src/daemon/store/index.js';
import { ConnectorInputSchema } from '../src/shared/connectors.js';
import { CONNECTOR_TOOL_NAMES } from '../src/shared/mcpSchemas.js';

const root = resolve(import.meta.dirname, '..');
const dataDir = mkdtempSync(join(tmpdir(), 'quadro-congw-'));
const projectDir = mkdtempSync(join(tmpdir(), 'quadro-congw-proj-'));
process.env['QUADRO_DATA_DIR'] = dataDir;

const store = createStore(openDb(':memory:'));
const router = new RpcRouter(nullLogger);
const tokens = new PaneTokens();
let port = 0;

const agents = new AgentManager({
  store,
  router,
  log: nullLogger,
  tokens,
  getUrl: () => `http://127.0.0.1:${port}`,
  mcpEntry: join(root, 'out', 'mcp', 'index.mjs'),
  harnessFactory: () =>
    new ClaudeHarness({
      spawnOverride: (args, o) => spawnAgent(process.execPath, [join(root, 'tests', 'fakes', 'fake-claude.mjs'), ...args], { cwd: o.cwd, env: { ...o.env, FAKE_MODE: 'simple' } }),
    }),
});
const hub = new ConnectorHub({ repo: store.connectors, vault: createMemoryVault(), log: nullLogger });
const events: unknown[] = [];
const service = new ConnectorService({
  repo: store.connectors,
  panes: store.panes,
  projects: store.projects,
  hub,
  askUser: (paneId, title, detail, actions) => agents.askUser(paneId, title, detail, actions),
  record: (_p, _pane, data) => events.push(data),
  log: nullLogger,
});
const http = createHttpServer({
  token: 'ui-token',
  log: nullLogger,
  startedAt: Date.now(),
  resolvePaneToken: (t) => tokens.resolve(t),
  control: createControlHandler({ agents, log: nullLogger, connectors: service }),
});

const project = () => store.projects.open(projectDir);
const mcpClients: Client[] = [];

async function mcpFor(paneId: string, role: 'solo' | 'worker' | 'master' | 'coordinator'): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'out', 'mcp', 'index.mjs')],
      env: { ...(process.env as Record<string, string>), QUADRO_URL: `http://127.0.0.1:${port}`, QUADRO_PANE_TOKEN: tokens.issue(paneId, role) },
    }),
  );
  mcpClients.push(client);
  return client;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string }> {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: r.isError === true, text: r.content[0]?.text ?? '' };
}

async function until(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

let soloId = '';

beforeAll(async () => {
  port = await listenLoopback(http);
  const { secrets: _s, ...fields } = ConnectorInputSchema.parse({ name: 'fake', description: 'Test server', command: process.execPath, args: [join(root, 'tests', 'fixtures', 'fake-mcp-server.mjs')] });
  const c = store.connectors.insert(fields, Date.now());
  store.connectors.projects.setEnabled(project().id, c.id, true);
  soloId = store.panes.create({
    projectId: project().id,
    kind: 'agent',
    title: 'solo',
    rect: { x: 0, y: 0, w: 600, h: 500 },
    config: { agent: 'claude', role: 'solo', permissionMode: 'auto' },
  }).id;
  // askUser needs a running agent: the approval lands in its transcript.
  await agents.start(soloId);
}, 60_000);

afterAll(async () => {
  for (const c of mcpClients) await c.close().catch(() => undefined);
  await agents.stopAll();
  await hub.stopAll();
  await new Promise<void>((r) => http.close(() => r()));
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

describe('connector gateway over the real MCP shim', () => {
  it('registers the 4 connector tools for every role', async () => {
    const worker = store.panes.create({ projectId: project().id, kind: 'agent', title: 'w', rect: { x: 700, y: 0, w: 10, h: 10 }, config: { agent: 'claude', role: 'worker', permissionMode: 'auto' } });
    for (const [id, role] of [[soloId, 'solo'], [worker.id, 'worker']] as const) {
      const c = await mcpFor(id, role);
      const names = (await c.listTools()).tools.map((t) => t.name);
      for (const n of CONNECTOR_TOOL_NAMES) expect(names).toContain(n);
    }
  });

  it('lists without starting the server, then a read-only tool passes straight through', async () => {
    const c = await mcpFor(soloId, 'solo');
    const list = await call(c, 'list_connectors');
    expect(list.text).toContain('- fake — Test server (stopped, tools not listed yet)');
    expect(hub.states()).toHaveLength(0);

    const r = await call(c, 'call_connector', { name: 'fake', tool: 'echo', args: { message: 'olá' } });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('<connector-output name="fake" tool="echo">');
    expect(r.text).toContain('olá');
    expect(agents.state(soloId).pendingApprovals).toHaveLength(0);

    // RNF4: with the tool cache, listing again does not start anything new.
    expect((await call(c, 'list_connectors')).text).toMatch(/fake — Test server \(ready, \d+ tools\)/);
  });

  it('write_thing asks; "allow always" runs it and the next call does not ask', async () => {
    const c = await mcpFor(soloId, 'solo');
    const first = call(c, 'call_connector', { name: 'fake', tool: 'write_thing', args: { what: 'x' } });
    await until(() => agents.state(soloId).pendingApprovals.length === 1);
    const pending = agents.state(soloId).pendingApprovals[0]!;
    expect(pending.title).toBe('Permitir fake · write_thing?');
    expect(pending.actions).toEqual(['allow_always']);
    agents.approve(soloId, pending.approvalId, 'allow_always');
    const r = await first;
    expect(r.isError).toBe(false);
    expect(r.text).toContain('x');

    const again = await call(c, 'call_connector', { name: 'fake', tool: 'write_thing', args: { what: 'y' } });
    expect(again.isError).toBe(false);
    expect(agents.state(soloId).pendingApprovals).toHaveLength(0);
  });

  it('a refusal and unknown names come back as readable errors', async () => {
    const id = store.panes.create({ projectId: project().id, kind: 'agent', title: 'ask', rect: { x: 0, y: 900, w: 600, h: 500 }, config: { agent: 'claude', role: 'solo', permissionMode: 'ask' } }).id;
    await agents.start(id);
    const c = await mcpFor(id, 'solo');
    const pending = call(c, 'call_connector', { name: 'fake', tool: 'echo', args: { message: 'm' } });
    await until(() => agents.state(id).pendingApprovals.length === 1);
    agents.approve(id, agents.state(id).pendingApprovals[0]!.approvalId, 'deny');
    const denied = await pending;
    expect(denied).toMatchObject({ isError: true });
    expect(denied.text).toMatch(/^CONNECTOR_DENIED/);

    expect((await call(c, 'call_connector', { name: 'nope', tool: 'x' })).text).toMatch(/^CONNECTOR_NOT_FOUND/);
    expect((await call(c, 'describe_connector', { name: 'fake', tool: 'nope' })).text).toMatch(/^TOOL_NOT_FOUND/);
    expect((await call(c, 'search_connectors', { query: 'github' })).text).toMatch(/^SEARCH_UNAVAILABLE/);
    expect(() => agents.approve(soloId, 'apr_x', 'allow_always')).toThrow();
  });

  it('a worker with an empty subset cannot use the project connectors', async () => {
    const w = store.panes.create({ projectId: project().id, kind: 'agent', title: 'w0', rect: { x: 1400, y: 0, w: 10, h: 10 }, config: { agent: 'claude', role: 'worker', permissionMode: 'bypass', connectors: [] } });
    const c = await mcpFor(w.id, 'worker');
    expect((await call(c, 'list_connectors')).text).toMatch(/No connector/);
    expect((await call(c, 'call_connector', { name: 'fake', tool: 'echo', args: { message: 'm' } })).text).toMatch(/^CONNECTOR_NOT_ALLOWED/);
    expect(events).toContainEqual(expect.objectContaining({ name: 'fake', tool: 'write_thing', result: 'ok' }));
  });
});
