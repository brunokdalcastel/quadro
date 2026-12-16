import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bumpVersionArgs,
  latestVersion,
  pickPackage,
  RegistryError,
  repoLink,
  searchRegistry,
  toConnectorInput,
  uniqueName,
  type FetchLike,
  type RegistryServerJson,
} from './registry.js';

const fixture = (n: string): string => readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'tests', 'fixtures', n), 'utf8');

interface Seen {
  url: string;
  headers: Record<string, string>;
}

function fakeFetch(body: string | (() => Response), seen: Seen[] = [], status = 200): FetchLike {
  return async (url, init) => {
    seen.push({ url, headers: init.headers });
    if (typeof body === 'function') return body();
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
  };
}

describe('searchRegistry', () => {
  it('reads a real answer (playwright): servers, status and next cursor', async () => {
    const seen: Seen[] = [];
    const page = await searchRegistry('playwright', undefined, 5, { fetch: fakeFetch(fixture('registry-playwright.json'), seen) });
    expect(page.servers).toHaveLength(5);
    expect(page.skipped).toBe(0);
    expect(page.nextCursor).toBe('com.pulsemcp/playwright-stealth:0.2.3');
    expect(page.servers[4]!.name).toBe('com.pulsemcp/playwright-stealth');
    expect(page.servers[4]!.status).toBe('active');
    const u = new URL(seen[0]!.url);
    expect(u.origin).toBe('https://registry.modelcontextprotocol.io');
    expect(u.pathname).toBe('/v0.1/servers');
    expect(u.searchParams.get('search')).toBe('playwright');
    expect(u.searchParams.get('limit')).toBe('5');
    expect(u.searchParams.get('version')).toBe('latest');
    expect(u.searchParams.has('cursor')).toBe(false);
    // generic user agent, no user data
    expect(seen[0]!.headers['user-agent']).toMatch(/^Quadro\/\d+\.\d+\.\d+$/);
  });

  it('sends the cursor for the next page', async () => {
    const seen: Seen[] = [];
    await searchRegistry('github', 'ai.smithery/x:1.0.0', 20, { fetch: fakeFetch(fixture('registry-github.json'), seen) });
    expect(new URL(seen[0]!.url).searchParams.get('cursor')).toBe('ai.smithery/x:1.0.0');
  });

  it('reads a real answer (github) where every server is remote', async () => {
    const page = await searchRegistry('github', undefined, 5, { fetch: fakeFetch(fixture('registry-github.json')) });
    expect(page.servers).toHaveLength(5);
    for (const s of page.servers) expect(toConnectorInput(s)).toMatchObject({ ok: false, unsupported: 'remote' });
  });

  it('skips a malformed entry but keeps the rest; a malformed page is an error', async () => {
    const body = JSON.stringify({ servers: [{ server: { name: 'a/b', version: '1.0.0' } }, { server: { version: 3 } }], metadata: {} });
    const page = await searchRegistry('x', undefined, 5, { fetch: fakeFetch(body) });
    expect(page.servers.map((s) => s.name)).toEqual(['a/b']);
    expect(page.skipped).toBe(1);
    expect(page.nextCursor).toBeUndefined();
    await expect(searchRegistry('x', undefined, 5, { fetch: fakeFetch('{"items":[]}') })).rejects.toBeInstanceOf(RegistryError);
    await expect(searchRegistry('x', undefined, 5, { fetch: fakeFetch('<html>') })).rejects.toThrow(/not valid JSON/);
  });

  it('HTTP errors and network failures become REGISTRY_UNAVAILABLE', async () => {
    await expect(searchRegistry('x', undefined, 5, { fetch: fakeFetch('oops', [], 503) })).rejects.toMatchObject({ code: 'REGISTRY_UNAVAILABLE', message: expect.stringMatching(/503/) });
    const broken: FetchLike = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(searchRegistry('x', undefined, 5, { fetch: broken })).rejects.toMatchObject({ code: 'REGISTRY_UNAVAILABLE' });
  });

  it('gives up after the timeout', async () => {
    const hang: FetchLike = (_url, init) =>
      new Promise((_res, rej) => {
        init.signal.addEventListener('abort', () => rej(init.signal.reason as Error));
      });
    await expect(searchRegistry('x', undefined, 5, { fetch: hang, timeoutMs: 30 })).rejects.toThrow(/did not answer in time/);
  });

  it('refuses a body over the cap, declared or streamed', async () => {
    const big = JSON.stringify({ servers: [], pad: 'x'.repeat(2000) });
    await expect(searchRegistry('x', undefined, 5, { fetch: fakeFetch(big), maxBytes: 1000 })).rejects.toThrow(/too large/);
    const declared = fakeFetch(() => new Response('{}', { headers: { 'content-length': String(5 * 1024 * 1024) } }));
    await expect(searchRegistry('x', undefined, 5, { fetch: declared })).rejects.toThrow(/too large/);
  });
});

describe('latestVersion', () => {
  it('reads one server and encodes the name in the path', async () => {
    const seen: Seen[] = [];
    const s = await latestVersion('io.github.github/github-mcp-server', { fetch: fakeFetch(fixture('registry-github-mcp-server-latest.json'), seen) });
    expect(seen[0]!.url).toBe('https://registry.modelcontextprotocol.io/v0.1/servers/io.github.github%2Fgithub-mcp-server/versions/latest');
    expect(s?.version).toBe('2.3.0');
  });

  it('404 → undefined', async () => {
    await expect(latestVersion('no/such', { fetch: fakeFetch('{"title":"Not Found"}', [], 404) })).resolves.toBeUndefined();
  });
});

describe('toConnectorInput', () => {
  it('npm (real fixture): npx with one -y, pinned version, optional vars left out', async () => {
    const page = await searchRegistry('playwright', undefined, 5, { fetch: fakeFetch(fixture('registry-playwright.json')) });
    const s = page.servers[4]!;
    expect(pickPackage(s)).toBe(0);
    const d = toConnectorInput(s);
    if (!d.ok) throw new Error('expected a draft');
    expect(d.packageType).toBe('npm');
    expect(d.input).toMatchObject({
      name: 'playwright-stealth',
      source: 'registry',
      registryName: 'com.pulsemcp/playwright-stealth',
      version: '0.2.3',
      command: 'npx',
      args: ['-y', 'playwright-stealth-mcp-server@0.2.3'],
      env: {},
      secretNames: [],
    });
    expect(d.input.description.length).toBeLessThanOrEqual(200);
    expect(d.optionalEnv.map((o) => o.name)).toContain('PROXY_PASSWORD');
    expect(d.optionalEnv.find((o) => o.name === 'PROXY_PASSWORD')?.isSecret).toBe(true);
  });

  it('npm without runtime arguments gets -y; package arguments, positional and named, go after the package', () => {
    const s: RegistryServerJson = {
      name: 'io.github.acme/Files Server',
      version: '1.4.0',
      description: 'x'.repeat(300),
      packages: [
        {
          registryType: 'npm',
          identifier: '@acme/files',
          version: '1.4.0',
          transport: { type: 'stdio' },
          packageArguments: [
            { type: 'positional', value: 'serve' },
            { type: 'named', name: '--root', default: '.' },
            { type: 'named', name: '--port', isRequired: true, valueHint: 'port' },
            { type: 'named', name: '--verbose' },
          ],
          environmentVariables: [
            { name: 'ACME_TOKEN', isRequired: true, isSecret: true },
            { name: 'ACME_REGION', isRequired: true, default: 'us' },
            { name: 'ACME_MODE', value: 'fast' },
          ],
        },
      ],
    };
    const d = toConnectorInput(s);
    if (!d.ok) throw new Error('expected a draft');
    expect(d.input.name).toBe('files-server');
    expect(d.input.description).toHaveLength(200);
    expect(d.input.args).toEqual(['-y', '@acme/files@1.4.0', 'serve', '--root', '.', '--port', '<port>']);
    expect(d.input.secretNames).toEqual(['ACME_TOKEN']);
    expect(d.input.env).toEqual({ ACME_REGION: 'us', ACME_MODE: 'fast' });
    expect(d.warnings.join('\n')).toMatch(/Preencha <port>/);
    expect(d.warnings.join('\n')).toMatch(/segredo ACME_TOKEN/);
  });

  it('pypi: uvx id==version with runtime arguments before the package', () => {
    const s: RegistryServerJson = {
      name: 'io.github.someone/sqlite-graph-memory',
      version: '0.3.11',
      packages: [
        {
          registryType: 'pypi',
          identifier: 'sqlite-graph-memory',
          version: '0.3.11',
          runtimeHint: 'uvx',
          transport: { type: 'stdio' },
          runtimeArguments: [
            { type: 'named', name: '--with', value: 'sqlite-graph-memory[lite]==0.3.11' },
            { type: 'named', name: '--python', value: '3.12' },
          ],
          environmentVariables: [{ name: 'MCP_SQLITE_DB', isRequired: true, description: 'Absolute path to the database' }],
        },
      ],
    };
    const d = toConnectorInput(s);
    if (!d.ok) throw new Error('expected a draft');
    expect(d.packageType).toBe('pypi');
    expect(d.input.command).toBe('uvx');
    expect(d.input.args).toEqual(['--with', 'sqlite-graph-memory[lite]==0.3.11', '--python', '3.12', 'sqlite-graph-memory==0.3.11']);
    expect(d.input.env).toEqual({ MCP_SQLITE_DB: '' });
    expect(d.warnings.join('\n')).toMatch(/Preencha a variável MCP_SQLITE_DB/);
  });

  it('oci (real fixture): -e NAME={token} becomes -e NAME with the secret in the environment, tag kept', async () => {
    const s = await latestVersion('io.github.github/github-mcp-server', { fetch: fakeFetch(fixture('registry-github-mcp-server-latest.json')) });
    const d = toConnectorInput(s!);
    if (!d.ok) throw new Error('expected a draft');
    expect(d.packageType).toBe('oci');
    expect(d.input.command).toBe('docker');
    expect(d.input.version).toBe('2.3.0');
    expect(d.input.args).toEqual([
      'run',
      '-i',
      '--rm',
      '-p',
      '127.0.0.1:8085:8085',
      '-e',
      'GITHUB_OAUTH_CALLBACK_PORT=8085',
      '-e',
      'GITHUB_PERSONAL_ACCESS_TOKEN',
      'ghcr.io/github/github-mcp-server:2.3.0',
    ]);
    // optional token: not in the form, offered as optional
    expect(d.input.secretNames).toEqual([]);
    expect(d.optionalEnv).toEqual([expect.objectContaining({ name: 'GITHUB_PERSONAL_ACCESS_TOKEN', isSecret: true })]);
    // never a secret placeholder on the command line
    expect(d.input.args.join(' ')).not.toMatch(/\{token\}/);
  });

  it('oci: declared variables go into the container with -e NAME; image without tag gets the version', () => {
    const s: RegistryServerJson = {
      name: 'io.github.x/encrypted-sqlite',
      version: '0.4.1',
      packages: [
        {
          registryType: 'oci',
          identifier: 'docker.io/x/encrypted-sqlite',
          version: '0.4.1',
          transport: { type: 'stdio' },
          environmentVariables: [
            { name: 'DB_PATH', isRequired: true, default: '/data/db.sqlite' },
            { name: 'DB_PASSPHRASE', isRequired: true, isSecret: true },
          ],
        },
      ],
    };
    const d = toConnectorInput(s);
    if (!d.ok) throw new Error('expected a draft');
    expect(d.input.args).toEqual(['run', '-i', '--rm', '-e', 'DB_PATH', '-e', 'DB_PASSPHRASE', 'docker.io/x/encrypted-sqlite:0.4.1']);
    expect(d.input.env).toEqual({ DB_PATH: '/data/db.sqlite' });
    expect(d.input.secretNames).toEqual(['DB_PASSPHRASE']);
  });

  it('a secret template in a non-docker argument stays a placeholder with a warning', () => {
    const s: RegistryServerJson = {
      name: 'a/b',
      version: '1.0.0',
      packages: [
        {
          registryType: 'npm',
          identifier: 'b',
          version: '1.0.0',
          packageArguments: [{ type: 'named', name: '--key', value: '{key}', variables: { key: { isSecret: true, isRequired: true } } }],
        },
      ],
    };
    const d = toConnectorInput(s);
    if (!d.ok) throw new Error('expected a draft');
    expect(d.input.args).toEqual(['-y', 'b@1.0.0', '--key', '{key}']);
    expect(d.warnings.join('\n')).toMatch(/segredo na linha de comando/);
  });

  it('remote-only and unsupported package types', () => {
    expect(toConnectorInput({ name: 'a/b', version: '1', remotes: [{ type: 'streamable-http', url: 'https://x' }] })).toEqual({ ok: false, unsupported: 'remote', reason: 'servidor remoto: em breve' });
    expect(toConnectorInput({ name: 'a/b', version: '1', packages: [{ registryType: 'nuget', identifier: 'X', transport: { type: 'stdio' } }] })).toMatchObject({ ok: false, unsupported: 'package', reason: expect.stringMatching(/nuget/) });
    // http transport inside a package counts as remote
    expect(toConnectorInput({ name: 'a/b', version: '1', packages: [{ registryType: 'oci', identifier: 'x', transport: { type: 'streamable-http' } }] })).toMatchObject({ ok: false, unsupported: 'remote' });
    // the first runnable package is chosen
    const mixed: RegistryServerJson = { name: 'a/b', version: '1.0.0', packages: [{ registryType: 'nuget', identifier: 'N' }, { registryType: 'pypi', identifier: 'p', version: '1.0.0' }] };
    expect(pickPackage(mixed)).toBe(1);
    expect(toConnectorInput(mixed)).toMatchObject({ ok: true, input: { command: 'uvx', args: ['p==1.0.0'] } });
  });
});

describe('helpers', () => {
  it('bumpVersionArgs swaps the pinned version', () => {
    expect(bumpVersionArgs(['-y', '@acme/files@1.4.0', '--x'], '1.4.0', '1.5.0')).toEqual(['-y', '@acme/files@1.5.0', '--x']);
    expect(bumpVersionArgs(['p==0.2.0'], '0.2.0', '0.3.0')).toEqual(['p==0.3.0']);
    expect(bumpVersionArgs(['run', '-i', 'ghcr.io/a/b:2.3.0'], '2.3.0', '2.4.0')).toEqual(['run', '-i', 'ghcr.io/a/b:2.4.0']);
    expect(bumpVersionArgs(['run', 'x'], '1.0.0', '2.0.0')).toBeUndefined();
  });

  it('uniqueName and repoLink', () => {
    expect(uniqueName('github', new Set(['github', 'github-2']))).toBe('github-3');
    expect(uniqueName('x', new Set())).toBe('x');
    expect(repoLink({ repository: { url: 'https://github.com/a/b' } })).toBe('https://github.com/a/b');
    expect(repoLink({ repository: { url: 'javascript:alert(1)' }, websiteUrl: 'http://x' })).toBeUndefined();
    expect(repoLink({ websiteUrl: 'https://site.dev' })).toBe('https://site.dev/');
  });
});
