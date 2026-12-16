import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorInputSchema, type Connector } from '../src/shared/connectors.js';
import { ConnectorHub, scopeFor } from '../src/daemon/connectors/hub.js';
import { renderToolResult } from '../src/daemon/connectors/result.js';
import { createMemoryVault } from '../src/daemon/connectors/vault.js';
import { nullLogger } from '../src/daemon/log.js';
import { openDb } from '../src/daemon/store/db.js';
import { createConnectorsRepo } from '../src/daemon/store/repos/connectorsRepo.js';

const SERVER = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url));
const SECRET = 'tok_live_9f8e7d6c5b4a';
const PROJECT = fileURLToPath(new URL('..', import.meta.url));

const hubs: ConnectorHub[] = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.stopAll()));
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function setup(env: Record<string, string> = {}) {
  const repo = createConnectorsRepo(openDb(':memory:'));
  const vault = createMemoryVault();
  const hub = new ConnectorHub({ repo, vault, log: nullLogger });
  hubs.push(hub);
  const { secrets: _s, ...fields } = ConnectorInputSchema.parse({ name: 'fake', command: process.execPath, args: [SERVER], env, secretNames: ['API_TOKEN'] });
  const c = repo.insert(fields, 1);
  const [cipher] = await vault.protect([SECRET]);
  repo.secrets.setCipher(c.id, 'API_TOKEN', cipher!);
  return { repo, hub, c, scope: (x: Connector) => scopeFor(x, 'p1', 'pane1', PROJECT) };
}

const textOf = (r: { content?: unknown }): string => ((r.content as { text?: string }[])[0]?.text ?? '');

describe('connectors over real stdio', () => {
  it('starts the server with the default environment plus the secret, without the pane token, and masks the secret', async () => {
    process.env['QUADRO_PANE_TOKEN'] = 'pane-token-must-not-leak';
    try {
      const { hub, c, scope, repo } = await setup({ PLAIN: 'plain-value' });
      const res = await hub.call(c, scope(c), 'env_dump', {});
      const env = JSON.parse(textOf(res)) as Record<string, string>;
      expect(env['API_TOKEN']).toBe(SECRET);
      expect(env['PLAIN']).toBe('plain-value');
      expect(env['QUADRO_PANE_TOKEN']).toBeUndefined();
      expect(env['PATH'] ?? env['Path']).toBeTruthy();

      const shown = renderToolResult(res, { name: 'fake', tool: 'env_dump', maxBytes: 64 * 1024, secrets: hub.secretsOf(scope(c).key) });
      expect(shown).not.toContain(SECRET);
      expect(shown).toContain('"API_TOKEN":"•••"');
      expect(hub.stderrOf(scope(c).key)).toContain('token=•••');

      const tools = repo.get(c.id)!.toolsCache!.map((t) => t.name).sort();
      expect(tools).toEqual(['child_pid', 'echo', 'env_dump', 'image', 'slow', 'write_thing']);
      expect(repo.get(c.id)!.toolPolicies['write_thing']).toEqual({ policy: 'ask', explicit: false });

      const img = await hub.call(c, scope(c), 'image', {});
      expect(renderToolResult(img, { name: 'fake', tool: 'image', maxBytes: 1024, secrets: [] })).toContain('[imagem: image/png, 2 KB — omitida]');
    } finally {
      delete process.env['QUADRO_PANE_TOKEN'];
    }
  });

  it('kills the whole process tree on stopAll, even when the server ignores stdin closing', async () => {
    const { hub, c, scope } = await setup({ FAKE_MCP_CHILD: '1' });
    const { pid, child } = JSON.parse(textOf(await hub.call(c, scope(c), 'child_pid', {}))) as { pid: number; child: number };
    expect(alive(pid)).toBe(true);
    expect(alive(child)).toBe(true);
    await hub.stopAll();
    // taskkill returns before Windows has torn the processes down.
    for (let i = 0; i < 30 && (alive(pid) || alive(child)); i++) await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
    expect(alive(child)).toBe(false);
    expect(hub.states()).toEqual([]);
  });

  it('a well-behaved server exits when its stdin closes', async () => {
    const { hub, c, scope } = await setup();
    const { pid } = JSON.parse(textOf(await hub.call(c, scope(c), 'child_pid', {}))) as { pid: number };
    await hub.stop(scope(c).key);
    for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
  });
});
