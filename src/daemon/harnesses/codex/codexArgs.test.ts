import { describe, expect, it } from 'vitest';
import { buildCodexArgs, codexPolicy, tomlString } from './codexArgs.js';

describe('buildCodexArgs', () => {
  const args = buildCodexArgs({
    command: 'C:\\Program Files\\nodejs\\node.exe',
    args: ['C:\\q\\out\\mcp\\index.mjs'],
    env: { QUADRO_URL: 'http://127.0.0.1:1', QUADRO_PANE_TOKEN: 'sekret' },
  });

  it('starts the app-server and injects the quadro MCP via -c', () => {
    expect(args[0]).toBe('app-server');
    expect(args).toContain('mcp_servers.quadro.command="C:\\\\Program Files\\\\nodejs\\\\node.exe"');
    expect(args).toContain('mcp_servers.quadro.args=["C:\\\\q\\\\out\\\\mcp\\\\index.mjs"]');
    expect(args).toContain('mcp_servers.quadro.env_vars=["QUADRO_URL","QUADRO_PANE_TOKEN"]');
  });

  it('never puts env values (the pane token) in argv', () => {
    expect(args.join(' ')).not.toContain('sekret');
    expect(args.join(' ')).not.toContain('http://127.0.0.1:1');
  });

  it('every override is preceded by -c', () => {
    args.slice(1).forEach((a, i) => {
      if (i % 2 === 0) expect(a).toBe('-c');
    });
  });
});

describe('tomlString', () => {
  it('escapes quotes, backslashes and control characters', () => {
    expect(tomlString('a"b\\c\nd')).toBe('"a\\"b\\\\c\\nd"');
  });
});

describe('codexPolicy', () => {
  it('maps the three permission modes', () => {
    expect(codexPolicy('ask')).toEqual({ approvalPolicy: 'on-request', sandbox: 'workspace-write', autoAcceptEdits: false });
    expect(codexPolicy('acceptEdits')).toEqual({ approvalPolicy: 'on-request', sandbox: 'workspace-write', autoAcceptEdits: true });
    expect(codexPolicy('auto')).toEqual({ approvalPolicy: 'on-request', sandbox: 'workspace-write', autoAcceptEdits: true, autoAcceptSafeCommands: true });
    expect(codexPolicy('bypass')).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access', autoAcceptEdits: false });
    for (const mode of ['ask', 'auto', 'acceptEdits', 'bypass'] as const) {
      expect(codexPolicy(mode, true)).toEqual({ approvalPolicy: 'never', sandbox: 'read-only', autoAcceptEdits: false });
    }
  });
});
