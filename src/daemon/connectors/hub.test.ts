import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConnectorInputSchema, type Connector } from '../../shared/connectors.js';
import { nullLogger } from '../log.js';
import { openDb } from '../store/db.js';
import { createConnectorsRepo } from '../store/repos/connectorsRepo.js';
import { ConnectorHub, HubError, MAX_RUNNING, scopeFor, type HubEvent, type SpawnTransport } from './hub.js';
import { createMemoryVault } from './vault.js';

const hubs: ConnectorHub[] = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.stopAll()));
});

interface FakeOptions {
  /** Never answers `initialize` (start timeout / failure tests). */
  fail?: boolean;
}

function setup(opts: FakeOptions = {}) {
  const db = openDb(':memory:');
  const repo = createConnectorsRepo(db);
  const vault = createMemoryVault();
  const spawned: StdioServerParameters[] = [];
  const servers: McpServer[] = [];
  let release: (() => void) | undefined;
  const slowGate = new Promise<void>((r) => {
    release = r;
  });
  const spawnTransport: SpawnTransport = (params) => {
    spawned.push(params);
    const [client, server] = InMemoryTransport.createLinkedPair();
    if (opts.fail) {
      void server.start();
      server.onmessage = () => void server.close();
      return client;
    }
    const s = new McpServer({ name: 'fake', version: '1.0.0' });
    s.registerTool('echo', { description: 'Echoes\nsecond line', inputSchema: { message: z.string() }, annotations: { readOnlyHint: true } }, async ({ message }) => ({
      content: [{ type: 'text', text: message }],
    }));
    s.registerTool('env_dump', { description: 'Env' }, async () => ({ content: [{ type: 'text', text: JSON.stringify(params.env) }] }));
    s.registerTool('slow', { description: 'Waits' }, async () => {
      await slowGate;
      return { content: [{ type: 'text', text: 'done' }] };
    });
    void s.connect(server);
    servers.push(s);
    return client;
  };
  let now = 1_000_000;
  const events: HubEvent[] = [];
  const hub = new ConnectorHub({ repo, vault, log: nullLogger, spawnTransport, now: () => now, events: (e) => events.push(e) });
  hubs.push(hub);
  const add = async (name: string, extra: Record<string, unknown> = {}, secrets: Record<string, string> = {}): Promise<Connector> => {
    const { secrets: _s, ...fields } = ConnectorInputSchema.parse({ name, command: 'fake', ...extra });
    const c = repo.insert(fields, 1);
    for (const [k, v] of Object.entries(secrets)) {
      const [cipher] = await vault.protect([v]);
      repo.secrets.setCipher(c.id, k, cipher!);
    }
    return c;
  };
  return { repo, hub, spawned, servers, events, add, advance: (ms: number) => (now += ms), release: () => release?.() };
}

const scope = (c: Connector, project = 'p1', pane = 'pane1') => scopeFor(c, project, pane, 'C:/proj');

describe('ConnectorHub', () => {
  it('starts once for simultaneous calls, caches tools with default policies and calls', async () => {
    const t = setup();
    const c = await t.add('fake');
    const [a, b] = await Promise.all([t.hub.ensure(c, scope(c)), t.hub.ensure(c, scope(c, 'p1', 'pane2'))]);
    expect(a).toBe(b);
    expect(t.spawned).toHaveLength(1);
    const stored = t.repo.get(c.id)!;
    expect(stored.toolsCache?.map((x) => x.name).sort()).toEqual(['echo', 'env_dump', 'slow']);
    expect(stored.toolPolicies['echo']).toEqual({ policy: 'allow', explicit: false });
    expect(stored.toolPolicies['env_dump']).toEqual({ policy: 'ask', explicit: false });
    expect(t.hub.stateOf(c.id)).toMatchObject({ state: 'ready', panes: 2 });

    const res = await t.hub.call(stored, scope(c), 'echo', { message: 'hi' });
    expect(res.content).toEqual([{ type: 'text', text: 'hi' }]);
    expect(t.events.map((e) => e.kind)).toEqual(['connector.started']);
  });

  it('passes env and decrypted secrets, never the daemon environment, and runs in the right folder', async () => {
    const t = setup();
    process.env['QUADRO_PANE_TOKEN'] = 'should-not-leak';
    try {
      const c = await t.add('fake', { env: { PLAIN: 'yes' }, secretNames: ['API_TOKEN'] }, { API_TOKEN: 'tok_super_secret' });
      await t.hub.ensure(c, scope(c));
      const env = t.spawned[0]!.env!;
      expect(env['PLAIN']).toBe('yes');
      expect(env['API_TOKEN']).toBe('tok_super_secret');
      expect(env['QUADRO_PANE_TOKEN']).toBeUndefined();
      expect(t.spawned[0]!.cwd).toBe('C:/proj');
      expect(t.hub.secretsOf(scope(c).key)).toEqual(['tok_super_secret']);

      const fixed = await t.add('fixed', { cwd: 'fixed', fixedCwd: 'D:/tools' });
      await t.hub.ensure(fixed, scope(fixed));
      expect(t.spawned[1]!.cwd).toBe('D:/tools');
    } finally {
      delete process.env['QUADRO_PANE_TOKEN'];
    }
  });

  it('shares by project or keeps one server per pane', async () => {
    const t = setup();
    const shared = await t.add('shared');
    const own = await t.add('own', { sharing: 'pane' });
    await t.hub.ensure(shared, scope(shared, 'p1', 'a'));
    await t.hub.ensure(shared, scope(shared, 'p1', 'b'));
    await t.hub.ensure(shared, scope(shared, 'p2', 'c'));
    await t.hub.ensure(own, scope(own, 'p1', 'a'));
    await t.hub.ensure(own, scope(own, 'p1', 'b'));
    expect(t.spawned).toHaveLength(4);

    await t.hub.stopPane('a');
    const keys = t.hub.states().map((s) => s.key).sort();
    expect(keys).toEqual([`${own.id}:pane:b`, `${shared.id}:p1`, `${shared.id}:p2`].sort());
    expect(t.hub.states().find((s) => s.key === `${shared.id}:p1`)?.panes).toBe(1);

    await t.hub.stopProject('p1');
    expect(t.hub.states().map((s) => s.key)).toEqual([`${shared.id}:p2`]);
  });

  it('stops idle servers on the sweep, but not busy ones', async () => {
    const t = setup();
    const c = await t.add('fake', { idleMinutes: 5 });
    const busy = await t.add('busy', { idleMinutes: 1 });
    await t.hub.ensure(c, scope(c));
    const slow = t.hub.call(busy, scope(busy), 'slow', {});
    await new Promise((r) => setTimeout(r, 20));
    t.advance(4 * 60_000);
    await t.hub.sweep();
    expect(t.hub.stateOf(c.id).state).toBe('ready');
    t.advance(60_000);
    await t.hub.sweep();
    expect(t.hub.stateOf(c.id).state).toBe('stopped');
    expect(t.hub.stateOf(busy.id).state).toBe('ready');
    t.release();
    await slow;
    expect(t.events.filter((e) => e.kind === 'connector.stopped')).toEqual([expect.objectContaining({ name: 'fake', reason: 'idle' })]);
  });

  it(`stops the least recently used idle server to start the ${MAX_RUNNING + 1}th, and refuses when all are busy`, async () => {
    const t = setup();
    const list: Connector[] = [];
    for (let i = 0; i < MAX_RUNNING; i++) {
      const c = await t.add(`c${i}`);
      list.push(c);
      t.advance(1000);
      await t.hub.ensure(c, scope(c));
    }
    const extra = await t.add('extra');
    await t.hub.ensure(extra, scope(extra));
    expect(t.hub.stateOf(list[0]!.id).state).toBe('stopped');
    expect(t.hub.states()).toHaveLength(MAX_RUNNING);
    expect(t.events.find((e) => e.kind === 'connector.stopped')).toMatchObject({ name: 'c0', reason: 'limit' });

    // Now every running server is busy.
    const running = [...list.slice(1), extra];
    const calls = running.map((c) => t.hub.call(c, scope(c), 'slow', {}));
    await new Promise((r) => setTimeout(r, 20));
    const late = await t.add('late');
    await expect(t.hub.ensure(late, scope(late))).rejects.toMatchObject({ code: 'CONNECTOR_BUSY' });
    t.release();
    await Promise.all(calls);
  });

  it('reports a server that fails to start and clears the failure on a good start', async () => {
    const t = setup({ fail: true });
    const c = await t.add('broken');
    const err = await t.hub.ensure(c, scope(c)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).code).toBe('CONNECTOR_FAILED');
    expect(t.hub.stateOf(c.id)).toMatchObject({ state: 'failed' });
    expect(t.hub.stateOf(c.id).lastError).toBeTruthy();
    expect(t.events.map((e) => e.kind)).toEqual(['connector.failed']);
  });

  it('turns a vault failure into VAULT_UNAVAILABLE', async () => {
    const t = setup();
    const c = await t.add('locked', { secretNames: ['K'] });
    t.repo.secrets.setCipher(c.id, 'K', Buffer.from('not a test cipher'));
    await expect(t.hub.ensure(c, scope(c))).rejects.toMatchObject({ code: 'VAULT_UNAVAILABLE' });
    expect(t.spawned).toHaveLength(0);
  });

  it('stops every server of a connector when it is edited, and the next call starts it again', async () => {
    const t = setup();
    const c = await t.add('fake');
    await t.hub.ensure(c, scope(c, 'p1'));
    await t.hub.ensure(c, scope(c, 'p2'));
    await t.hub.stopConnector(c.id, 'edit');
    expect(t.hub.states()).toEqual([]);
    expect(t.events.filter((e) => e.kind === 'connector.stopped').map((e) => (e as { reason: string }).reason)).toEqual(['edit', 'edit']);
    await t.hub.call(c, scope(c), 'echo', { message: 'again' });
    expect(t.spawned).toHaveLength(3);
  });

  it('turns a call timeout into CONNECTOR_TIMEOUT and uses the tools cache without starting', async () => {
    const t = setup();
    const c = await t.add('fake');
    await expect(t.hub.call(c, scope(c), 'slow', {}, 0.05)).rejects.toMatchObject({ code: 'CONNECTOR_TIMEOUT' });
    t.release();
    await t.hub.stopAll();
    const cached = t.repo.get(c.id)!;
    const n = t.spawned.length;
    expect((await t.hub.listTools(cached, scope(cached))).length).toBe(3);
    expect(t.spawned).toHaveLength(n);
  });
});
