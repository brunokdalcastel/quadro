import { describe, expect, it } from 'vitest';
import { ConnectorInputSchema, type ConnectorRuntime } from '../../shared/connectors.js';
import { nullLogger } from '../log.js';
import { RpcError } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createConnectorsRepo } from '../store/repos/connectorsRepo.js';
import type { RegistryServer } from './registry.js';
import { RegistryError } from './registry.js';
import { ConnectorAdmin, type ConnectorAdminDeps } from './rpc.js';
import { createMemoryVault } from './vault.js';

const input = (name: string, extra: Record<string, unknown> = {}) => ConnectorInputSchema.parse({ name, command: 'npx', args: ['-y', `${name}@1.0.0`], ...extra });

function setup(over: Partial<ConnectorAdminDeps> = {}) {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO projects VALUES ('p1', 'C:/a', 'a', 1, 1, '{"x":0,"y":0,"zoom":1}')`);
  const repo = createConnectorsRepo(db);
  const stopped: string[] = [];
  const keysStopped: string[] = [];
  const runtimes: ConnectorRuntime[] = [];
  const changed: (string | undefined)[] = [];
  const hub: ConnectorAdminDeps['hub'] = {
    ensure: async (c) => {
      repo.setToolsCache(c.id, [{ name: 'read', inputSchema: {}, annotations: { readOnlyHint: true } }, { name: 'write', inputSchema: {} }], 5);
      return { client: { getServerVersion: () => ({ name: 'fake-mcp', version: '1.2.3' }) } } as never;
    },
    stop: async (key) => void keysStopped.push(key),
    stopConnector: async (id) => void stopped.push(id),
    states: () => runtimes,
    stateOf: () => ({ state: 'stopped', panes: 0 }),
    stderrOf: () => 'hello from stderr',
  };
  const admin = new ConnectorAdmin({
    repo,
    hub,
    vault: createMemoryVault(),
    projects: { get: (id) => (id === 'p1' ? { path: 'C:/a' } : undefined) },
    log: nullLogger,
    changed: (id) => changed.push(id),
    now: () => 100,
    ...over,
  });
  return { admin, repo, stopped, keysStopped, runtimes, changed };
}

describe('ConnectorAdmin', () => {
  it('creates a connector with a secret that never comes back in list/get', async () => {
    const { admin, repo } = setup();
    const saved = await admin.save(undefined, input('github', { secretNames: ['GITHUB_TOKEN'], secrets: { GITHUB_TOKEN: 'ghp_supersecret123' } }));
    expect(saved.secretsSet).toEqual(['GITHUB_TOKEN']);
    const all = JSON.stringify([admin.list('p1'), admin.get(saved.id)]);
    expect(all).not.toContain('ghp_supersecret123');
    expect(repo.secrets.ciphers(saved.id)[0]?.cipher.toString('utf8')).not.toContain('supersecret');
    expect(admin.list('p1')[0]?.inProject).toBe(false);
    expect(admin.list()[0]?.inProject).toBeUndefined();
  });

  it('refuses a secret value for a name not marked as secret and a duplicate name', async () => {
    const { admin } = setup();
    await expect(admin.save(undefined, input('a', { secrets: { X: 'v' } }))).rejects.toBeInstanceOf(RpcError);
    await admin.save(undefined, input('a'));
    await expect(admin.save(undefined, input('a'))).rejects.toThrow(/already exists/);
  });

  it('saves nothing when the vault fails', async () => {
    const { admin, repo } = setup({ vault: { protect: () => Promise.reject(new Error('dpapi down')), unprotect: () => Promise.reject(new Error('x')) } });
    await expect(admin.save(undefined, input('a', { secretNames: ['K'], secrets: { K: 'v' } }))).rejects.toThrow(/vault/);
    expect(repo.list()).toEqual([]);
  });

  it('stops running servers only when how it runs or a secret changed', async () => {
    const { admin, stopped } = setup();
    const c = await admin.save(undefined, input('a', { secretNames: ['K'], secrets: { K: 'v1' } }));
    await admin.save(c.id, input('a', { description: 'only the text', secretNames: ['K'] }));
    expect(stopped).toEqual([]);
    await admin.save(c.id, input('a', { description: 'only the text', secretNames: ['K'], secrets: { K: 'v2' } }));
    expect(stopped).toEqual([c.id]);
    await admin.save(c.id, input('a', { args: ['other'], secretNames: ['K'] }));
    expect(stopped).toEqual([c.id, c.id]);
  });

  it('deletes ciphers of removed or cleared secrets and clears the tools cache when the command changes', async () => {
    const { admin, repo } = setup();
    const c = await admin.save(undefined, input('a', { secretNames: ['K', 'L'], secrets: { K: 'v', L: 'w' } }));
    repo.setToolsCache(c.id, [{ name: 't', inputSchema: {} }], 1);
    await admin.save(c.id, input('a', { secretNames: ['K'], secrets: { K: null } }));
    expect(repo.secrets.listSecretNames(c.id)).toEqual([]);
    expect(repo.get(c.id)?.toolsCache).toHaveLength(1);
    await admin.save(c.id, input('a', { command: 'uvx' }));
    expect(repo.get(c.id)?.toolsCache).toBeUndefined();
    expect(repo.get(c.id)?.toolPolicies['t']).toBeDefined();
  });

  it('sets explicit policies and the project switch; turning off stops that project\'s servers', async () => {
    const { admin, runtimes, keysStopped, changed } = setup();
    const c = await admin.save(undefined, input('a'));
    expect(admin.setPolicy(c.id, 'write', 'allow').toolPolicies['write']).toEqual({ policy: 'allow', explicit: true });
    await admin.setProject('p1', c.id, true);
    expect(admin.list('p1')[0]?.inProject).toBe(true);
    runtimes.push({ connectorId: c.id, key: `${c.id}:p1`, projectId: 'p1', state: 'ready', panes: 1, inFlight: 0, lastUsed: 1 });
    await admin.setProject('p1', c.id, false);
    expect(keysStopped).toEqual([`${c.id}:p1`]);
    await expect(admin.setProject('nope', c.id, true)).rejects.toThrow(/project not found/);
    expect(changed.length).toBeGreaterThanOrEqual(4);
  });

  it('tests a connector apart from any project and always stops it', async () => {
    const { admin, keysStopped } = setup();
    const c = await admin.save(undefined, input('a'));
    const r = await admin.test(c.id, 'p1');
    expect(r).toMatchObject({ ok: true, serverName: 'fake-mcp', serverVersion: '1.2.3', tools: ['read', 'write'], stderr: 'hello from stderr' });
    expect(keysStopped).toEqual([`test:${c.id}`]);
  });

  it('reports a failed test instead of throwing', async () => {
    const s = setup();
    const c = await s.admin.save(undefined, input('a'));
    const failing = new ConnectorAdmin({
      repo: s.repo,
      hub: { ...({} as ConnectorAdminDeps['hub']), ensure: () => Promise.reject(new Error('did not start: boom')), stop: async () => undefined, stderrOf: () => '', states: () => [], stateOf: () => ({ state: 'failed', panes: 0 }), stopConnector: async () => undefined },
      vault: createMemoryVault(),
      projects: { get: () => undefined },
      log: nullLogger,
    });
    const r = await failing.test(c.id);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/boom/);
  });

  it('deletes: stops its servers first', async () => {
    const { admin, stopped, repo } = setup();
    const c = await admin.save(undefined, input('a'));
    await admin.delete(c.id);
    expect(stopped).toEqual([c.id]);
    expect(repo.list()).toEqual([]);
    await expect(admin.delete(c.id)).rejects.toThrow(/not found/);
  });

  it('checks a runtime by path or through where', async () => {
    const { admin } = setup({ where: async (n) => (n === 'npx' ? 'C:\\node\\npx.cmd' : undefined), exists: (p) => p === 'C:\\x\\server.exe' });
    expect(await admin.checkRuntime('npx')).toEqual({ found: true, path: 'C:\\node\\npx.cmd' });
    expect(await admin.checkRuntime('uvx')).toEqual({ found: false });
    expect(await admin.checkRuntime('C:\\x\\server.exe')).toEqual({ found: true, path: 'C:\\x\\server.exe' });
    expect(await admin.checkRuntime('C:\\y\\no.exe')).toEqual({ found: false });
  });

  it('search: drafts with unique names, added entries marked, registry failure as error text', async () => {
    const servers: RegistryServer[] = [
      { name: 'io.github.acme/github', version: '1.4.0', status: 'active', description: 'GitHub', repository: { url: 'https://github.com/acme/gh' }, packages: [{ registryType: 'npm', identifier: '@acme/gh', version: '1.4.0' }] },
      { name: 'io.github.acme/remote', version: '2.0.0', status: 'deprecated', remotes: [{ type: 'sse', url: 'https://x' }] },
    ];
    const asked: unknown[] = [];
    const { admin } = setup({ registry: { search: async (q, c) => (asked.push([q, c]), { servers, skipped: 0, nextCursor: 'n1' }), latest: async () => undefined } });
    await admin.save(undefined, input('github'));
    const r = await admin.search('git', 'c0');
    expect(asked).toEqual([['git', 'c0']]);
    expect(r.nextCursor).toBe('n1');
    expect(r.items[0]).toMatchObject({ registryName: 'io.github.acme/github', supported: true, repoUrl: 'https://github.com/acme/gh', packageTypes: ['npm'] });
    expect(r.items[0]!.draft?.input).toMatchObject({ name: 'github-2', command: 'npx', args: ['-y', '@acme/gh@1.4.0'], source: 'registry', version: '1.4.0' });
    expect(r.items[0]!.addedAs).toBeUndefined();
    expect(r.items[1]).toMatchObject({ supported: false, reason: 'servidor remoto: em breve', status: 'deprecated' });
    expect(r.items[1]!.draft).toBeUndefined();

    await admin.save(undefined, input('gh', { source: 'registry', registryName: 'io.github.acme/github', version: '1.4.0' }));
    expect((await admin.search('git')).items[0]!.addedAs).toBe('gh');

    const down = setup({ registry: { search: async () => Promise.reject(new RegistryError('the registry answered HTTP 503')), latest: async () => undefined } });
    expect(await down.admin.search('git')).toEqual({ items: [], error: 'não consegui consultar o catálogo: the registry answered HTTP 503' });
    expect((await setup().admin.search('git')).error).toMatch(/não está disponível/);
  });

  it('checkUpdates asks only for pinned registry connectors and skips failures', async () => {
    const latest: Record<string, RegistryServer | Error | undefined> = {
      'r/a': { name: 'r/a', version: '1.1.0', status: 'active', packages: [{ registryType: 'npm', identifier: 'a', version: '1.1.0' }] },
      'r/b': { name: 'r/b', version: '1.0.0', status: 'active', packages: [{ registryType: 'npm', identifier: 'b', version: '1.0.0' }] },
      'r/c': new RegistryError('down'),
    };
    const asked: string[] = [];
    const { admin } = setup({
      registry: {
        search: async () => ({ servers: [], skipped: 0 }),
        latest: async (n) => {
          asked.push(n);
          const v = latest[n];
          if (v instanceof Error) throw v;
          return v;
        },
      },
    });
    const a = await admin.save(undefined, input('a', { source: 'registry', registryName: 'r/a', version: '1.0.0' }));
    await admin.save(undefined, input('b', { source: 'registry', registryName: 'r/b', version: '1.0.0' }));
    await admin.save(undefined, input('c', { source: 'registry', registryName: 'r/c', version: '1.0.0' }));
    await admin.save(undefined, input('d', { source: 'registry', registryName: 'r/d', version: '1.0.0' }));
    await admin.save(undefined, input('manual'));
    expect(await admin.checkUpdates()).toEqual([{ id: a.id, current: '1.0.0', latest: '1.1.0' }]);
    expect(asked.sort()).toEqual(['r/a', 'r/b', 'r/c', 'r/d']);
  });

  it('applyUpdate swaps the version, keeps secrets and tool rules, clears the tools cache and stops servers', async () => {
    const { admin, repo, stopped } = setup();
    const c = await admin.save(undefined, input('a', { source: 'registry', registryName: 'r/a', version: '1.0.0', secretNames: ['K'], secrets: { K: 'v' } }));
    repo.setToolsCache(c.id, [{ name: 'read', inputSchema: {} }], 5);
    admin.setPolicy(c.id, 'read', 'block');
    const u = await admin.applyUpdate(c.id, '1.1.0');
    expect(u.args).toEqual(['-y', 'a@1.1.0']);
    expect(u.version).toBe('1.1.0');
    expect(u.secretsSet).toEqual(['K']);
    expect(u.toolPolicies['read']).toEqual({ policy: 'block', explicit: true });
    expect(u.toolsCache).toBeUndefined();
    expect(stopped).toEqual([c.id]);

    const m = await admin.save(undefined, input('m', { args: ['server.js'], version: '1.0.0' }));
    await expect(admin.applyUpdate(m.id, '2.0.0')).rejects.toThrow(/edite o conector à mão/);
    const n = await admin.save(undefined, input('n'));
    await expect(admin.applyUpdate(n.id, '2.0.0')).rejects.toThrow(/no pinned version/);
  });
});

describe('ConnectorAdmin import (K9)', () => {
  const files: Record<string, string> = {
    'C:/home/.claude.json': JSON.stringify({
      mcpServers: { github: { command: 'npx', args: ['-y', 'gh'], env: { GITHUB_TOKEN: 'ghp_secretvalue123' } } },
      projects: { 'C:/a': { mcpServers: { local: { command: 'node', args: ['t.js'] } } } },
    }),
    'C:/home/.codex/config.toml': '[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "gh"]\n[mcp_servers.other]\ncommand = "uvx"\nargs = ["o"]\n',
  };
  const over = { readText: (p: string) => files[p], configPaths: { claude: 'C:/home/.claude.json', codex: 'C:/home/.codex/config.toml' } };

  it('scans without secret values and imports, sending secrets to the vault', async () => {
    const { admin, repo } = setup(over);
    const scan = admin.importScan('p1');
    expect(scan.items.map((i) => i.key)).toEqual(['claude-user:github', 'claude-project:local', 'codex:github', 'codex:other']);
    expect(JSON.stringify(scan)).not.toContain('ghp_secretvalue123');

    const r = await admin.importApply('p1', ['claude-user:github', 'claude-project:local', 'codex:github', 'gone:x']);
    expect(r.added).toEqual(['github', 'local']);
    expect(r.errors).toEqual([
      { key: 'codex:github', error: 'já existe como "github"' },
      { key: 'gone:x', error: 'não está mais nos arquivos do Claude/Codex' },
    ]);
    const gh = repo.list().find((c) => c.name === 'github')!;
    expect(gh.source).toBe('claude');
    expect(repo.secrets.listSecretNames(gh.id)).toEqual(['GITHUB_TOKEN']);
    expect(admin.importScan('p1').items.find((i) => i.key === 'codex:github')?.alreadyAdded).toBe('github');
  });

  it('reports a file it cannot read and keeps the other', () => {
    const { admin } = setup({
      ...over,
      readText: (p: string) => {
        if (p.endsWith('.json')) throw new Error('EACCES');
        return files[p];
      },
    });
    const scan = admin.importScan();
    expect(scan.warnings[0]).toMatch(/Claude Code: EACCES/);
    expect(scan.items.map((i) => i.key)).toEqual(['codex:github', 'codex:other']);
  });
});
