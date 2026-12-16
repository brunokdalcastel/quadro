import { describe, expect, it } from 'vitest';
import { claudeConfigPath, codexServerShape, parseCodexServers, readClaudeServers, sameDir, scanImports } from './importCli.js';

const shapeOf = (toml: string, name: string) => {
  const raw = parseCodexServers(toml).servers.get(name);
  if (!raw) throw new Error(`no server ${name}`);
  return codexServerShape(raw);
};

describe('parseCodexServers', () => {
  it('reads tables, env sub-table, both string kinds and escapes', () => {
    const toml = [
      'model = "x" # comment',
      '[mcp_servers.github]',
      "command = 'C:\\tools\\npx.cmd'",
      'args = ["-y", "@scope/server@1.0.0", "tab\\there", "q\\"uote", "\\u00e9"]',
      'startup_timeout_sec = 120',
      '',
      '[mcp_servers.github.env]',
      'GITHUB_TOKEN = "ghp_value"',
      "LOG = 'debug'",
    ].join('\r\n');
    const s = shapeOf(toml, 'github');
    expect(s).toEqual({
      ok: true,
      enabled: true,
      envVars: [],
      shape: { command: 'C:\\tools\\npx.cmd', args: ['-y', '@scope/server@1.0.0', 'tab\there', 'q"uote', 'é'], env: { GITHUB_TOKEN: 'ghp_value', LOG: 'debug' } },
    });
  });

  it('reads multi-line arrays with comments, trailing commas and inline env tables', () => {
    const toml = `
[mcp_servers.fs]
args = [
  "-y", # the package
  "server-fs",
  "C:/a",
]
command = "npx"
env = { A = "1", "B" = 'two' }
cwd = "C:/work"
`;
    expect(shapeOf(toml, 'fs')).toMatchObject({ ok: true, shape: { command: 'npx', args: ['-y', 'server-fs', 'C:/a'], env: { A: '1', B: 'two' }, cwd: 'C:/work' } });
  });

  it('honours enabled = false and lists env_vars', () => {
    const toml = '[mcp_servers.a]\ncommand = "x"\nenabled = false\nenv_vars = ["HOME_THING"]\n';
    expect(shapeOf(toml, 'a')).toMatchObject({ ok: true, enabled: false, envVars: ['HOME_THING'] });
  });

  it('ignores tools sub-tables and other tables, and reads [mcp_servers] with inline servers', () => {
    const toml = `
[profiles.x]
y = [[1, 2], [3]]
z = 1979-05-27 07:32:00
[mcp_servers]
inline = { command = "node", args = ["s.js"] }
[mcp_servers.remote]
url = "https://example.test/mcp"
[mcp_servers.remote.tools.delete]
approval_mode = "prompt"
`;
    const p = parseCodexServers(toml);
    expect(p.error).toBeUndefined();
    expect(codexServerShape(p.servers.get('inline')!)).toMatchObject({ ok: true, shape: { command: 'node', args: ['s.js'] } });
    expect(codexServerShape(p.servers.get('remote')!)).toMatchObject({ ok: true, shape: { url: 'https://example.test/mcp' } });
  });

  it('marks what it does not understand instead of guessing', () => {
    expect(shapeOf('[mcp_servers.a]\ncommand = """x"""\n', 'a')).toMatchObject({ ok: false });
    expect(shapeOf('[mcp_servers.a]\ncommand = "x"\nenv.K = "v"\n', 'a')).toMatchObject({ ok: false });
    expect(shapeOf('[mcp_servers.a]\ncommand = "x"\n[mcp_servers.a.headers]\nk = "v"\n', 'a')).toMatchObject({ ok: false });
    expect(shapeOf('[[mcp_servers.a]]\ncommand = "x"\n', 'a')).toMatchObject({ ok: false });
    expect(shapeOf('[mcp_servers.a]\ncommand = "x"\n[mcp_servers.a.env]\nN = 3\n', 'a')).toMatchObject({ ok: false });
  });

  it('stops at a syntax error, keeping the servers read before it', () => {
    const p = parseCodexServers('[mcp_servers.ok]\ncommand = "x"\n[mcp_servers.bad]\ncommand = "unclosed\n[mcp_servers.after]\ncommand = "y"\n');
    expect(p.error).toMatch(/linha 4/);
    expect(codexServerShape(p.servers.get('ok')!)).toMatchObject({ ok: true });
    expect(codexServerShape(p.servers.get('bad')!)).toMatchObject({ ok: false });
    expect(p.servers.has('after')).toBe(false);
  });
});

describe('readClaudeServers', () => {
  const json = JSON.stringify({
    mcpServers: { u: { type: 'stdio', command: 'npx', args: ['u'] } },
    projects: { 'C:/Users/Me/Proj': { mcpServers: { p: { command: 'node', args: ['p.js'] } } }, 'C:/Other': { mcpServers: { o: { command: 'x' } } } },
  });
  it('returns the user servers and only the active project servers', () => {
    const r = readClaudeServers(json, 'c:\\users\\me\\proj\\');
    expect(Object.keys(r.user)).toEqual(['u']);
    expect(Object.keys(r.project)).toEqual(['p']);
    expect(readClaudeServers(json).project).toEqual({});
  });
  it('reports an invalid file', () => {
    expect(readClaudeServers('{nope').warning).toMatch(/JSON/);
  });
  it('compares folders the way .claude.json writes them and honours CLAUDE_CONFIG_DIR', () => {
    expect(sameDir('C:/A/b', 'c:\\a\\B\\')).toBe(true);
    expect(sameDir('C:/A/b', 'C:/A/bc')).toBe(false);
    expect(claudeConfigPath({ CLAUDE_CONFIG_DIR: 'D:\\cfg' }, 'C:\\home')).toMatch(/^D:\\cfg[\\/]\.claude\.json$/);
    expect(claudeConfigPath({}, 'C:\\home')).toMatch(/^C:\\home[\\/]\.claude\.json$/);
  });
});

describe('scanImports', () => {
  const claudeJson = JSON.stringify({
    mcpServers: {
      quadro: { command: 'node', args: ['q'] },
      github: { command: 'npx', args: ['-y', 'gh'], env: { GITHUB_TOKEN: 'ghp_secretvalue123', LOG: 'info' } },
      web: { type: 'http', url: 'https://x.test' },
    },
    projects: { 'C:/p': { mcpServers: { Local_Tool: { command: 'node', args: ['t.js'], env: { API_KEY: '' } } } } },
  });
  const codexToml = '[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "gh"]\nenabled = false\n[mcp_servers.weird]\ncommand = """a"""\n';

  it('lists both CLIs, skips quadro, marks remotes, unreadables, duplicates and secrets', () => {
    const r = scanImports({ claudeJson, codexToml, projectDir: 'C:\\p', catalog: [{ name: 'existing', command: 'NPX', args: ['-y', 'gh'] }] });
    const by = Object.fromEntries(r.items.map((i) => [i.candidate.key, i]));
    expect(Object.keys(by).sort()).toEqual(['claude-project:Local_Tool', 'claude-user:github', 'claude-user:web', 'codex:github', 'codex:weird']);
    expect(by['claude-user:web']!.candidate.status).toBe('remote');
    expect(by['codex:weird']!.candidate.status).toBe('unreadable');

    const gh = by['claude-user:github']!;
    expect(gh.candidate.alreadyAdded).toBe('existing');
    expect(gh.candidate.preview).toMatchObject({ name: 'github', env: { LOG: 'info' }, secretNames: ['GITHUB_TOKEN'] });
    expect(JSON.stringify(gh.candidate)).not.toContain('ghp_secretvalue123');
    expect(gh.input?.secrets).toEqual({ GITHUB_TOKEN: 'ghp_secretvalue123' });
    expect(gh.input?.source).toBe('claude');

    const cx = by['codex:github']!;
    expect(cx.candidate.preview?.name).toBe('github-2');
    expect(cx.candidate.disabledThere).toBe(true);
    expect(cx.input?.source).toBe('codex');

    const local = by['claude-project:Local_Tool']!;
    expect(local.candidate.preview?.name).toBe('local_tool');
    expect(local.candidate.warnings.join(' ')).toMatch(/segredo sem valor: API_KEY/);
  });

  it('works with missing files and reports a broken config.toml', () => {
    expect(scanImports({ catalog: [] })).toEqual({ items: [], warnings: [] });
    expect(scanImports({ codexToml: 'x = ', catalog: [] }).warnings[0]).toMatch(/config\.toml/);
  });
});
