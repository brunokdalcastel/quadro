import { describe, expect, it } from 'vitest';
import { looksSecret, normalizeName, parseMcpServersJson } from './importJson.js';

describe('looksSecret', () => {
  it('marks secret-looking names and leaves PATH-like ones alone', () => {
    expect(looksSecret('GITHUB_PERSONAL_ACCESS_TOKEN', 'x')).toBe(true);
    expect(looksSecret('API_KEY', 'x')).toBe(true);
    expect(looksSecret('DB_PASS', 'x')).toBe(true);
    expect(looksSecret('GITLAB_PAT', 'x')).toBe(true);
    expect(looksSecret('OPENAI_APIKEY', 'x')).toBe(true);
    expect(looksSecret('PATH', 'C:\\bin')).toBe(false);
    expect(looksSecret('KEYBOARD_LAYOUT', 'br')).toBe(false);
    expect(looksSecret('LOG_LEVEL', 'debug')).toBe(false);
  });
  it('marks a credential value under an innocent name', () => {
    expect(looksSecret('GH', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toBe(true);
  });
});

describe('normalizeName', () => {
  it('lowercases and replaces other characters', () => {
    expect(normalizeName('GitHub Server')).toBe('github-server');
    expect(normalizeName('@scope/pkg')).toBe('scope-pkg');
    expect(normalizeName('---')).toBe('conector');
    expect(normalizeName('x'.repeat(60))).toHaveLength(40);
  });
});

describe('parseMcpServersJson', () => {
  it('reads the mcpServers map with args, env and secrets', () => {
    const r = parseMcpServersJson(
      JSON.stringify({
        mcpServers: {
          github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: 'abc123', LOG_LEVEL: 'info' } },
        },
      }),
    );
    expect(r.warnings).toEqual([]);
    expect(r.items).toHaveLength(1);
    const g = r.items[0]!;
    expect(g.name).toBe('github');
    expect(g.command).toBe('npx');
    expect(g.args).toEqual(['-y', '@modelcontextprotocol/server-github']);
    expect(g.env).toEqual({ LOG_LEVEL: 'info' });
    expect(g.secretNames).toEqual(['GITHUB_TOKEN']);
    expect(g.secrets).toEqual({ GITHUB_TOKEN: 'abc123' });
  });

  it('accepts the inner map and a single server object', () => {
    expect(parseMcpServersJson('{"fs": {"command": "node", "args": ["server.js"]}}').items[0]?.name).toBe('fs');
    expect(parseMcpServersJson('{"command": "uvx", "args": ["mcp-server-time"]}').items[0]?.command).toBe('uvx');
  });

  it('reports remote servers, quadro, missing command and bad JSON', () => {
    const r = parseMcpServersJson(
      JSON.stringify({
        mcpServers: {
          remote: { url: 'https://example.com/mcp' },
          sse: { type: 'sse', command: 'x' },
          quadro: { command: 'node' },
          nocmd: { args: [] },
          ok: { command: 'node' },
        },
      }),
    );
    expect(r.items.map((i) => i.name)).toEqual(['ok']);
    expect(r.warnings).toHaveLength(4);
    expect(r.warnings.join('\n')).toMatch(/remoto/);
    expect(parseMcpServersJson('{nope').warnings[0]).toMatch(/JSON inválido/);
    expect(parseMcpServersJson('[]').items).toEqual([]);
  });

  it('normalizes names, avoids duplicates and keeps an empty secret unset', () => {
    const r = parseMcpServersJson(JSON.stringify({ mcpServers: { 'My Server': { command: 'a', env: { API_KEY: '' } }, 'my server': { command: 'b' } } }));
    expect(r.items.map((i) => i.name)).toEqual(['my-server', 'my-server-2']);
    expect(r.items[0]?.secretNames).toEqual(['API_KEY']);
    expect(r.items[0]?.secrets).toBeUndefined();
    expect(r.warnings.some((w) => w.includes('virou'))).toBe(true);
  });

  it('refuses invalid args and variables', () => {
    expect(parseMcpServersJson('{"a": {"command": "x", "args": [{}]}}').items).toEqual([]);
    expect(parseMcpServersJson('{"a": {"command": "x", "env": {"1BAD": "v"}}}').items).toEqual([]);
  });
});
