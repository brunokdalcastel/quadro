import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { StartOptions } from '../types.js';
import { buildClaudeArgs, mcpConfigJson, removeMcpConfig, writeMcpConfig } from './claudeArgs.js';

const base: StartOptions = {
  paneId: 'pane_1',
  cwd: 'C:\\proj',
  role: 'solo',
  permissionMode: 'ask',
  mcp: { command: 'node', args: ['C:\\q\\mcp.mjs'], env: { QUADRO_URL: 'http://127.0.0.1:1', QUADRO_PANE_TOKEN: 'secret-token' } },
};

describe('buildClaudeArgs', () => {
  it('has the required stream-json flags and permission tool, and never --bare', () => {
    const a = buildClaudeArgs(base, 'cfg.json');
    expect(a).toEqual([
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--mcp-config',
      'cfg.json',
      '--permission-prompt-tool',
      'mcp__quadro__permission_prompt',
      '--allowedTools=mcp__quadro',
      '--disallowedTools=AskUserQuestion',
    ]);
    expect(a).not.toContain('--bare');
  });

  it('maps permission modes', () => {
    expect(buildClaudeArgs({ ...base, permissionMode: 'acceptEdits' }, 'c').join(' ')).toContain('--permission-mode acceptEdits');
    expect(buildClaudeArgs({ ...base, permissionMode: 'bypass' }, 'c').join(' ')).toContain('--permission-mode bypassPermissions');
    expect(buildClaudeArgs({ ...base, permissionMode: 'auto' }, 'c').join(' ')).toContain('--permission-mode auto');
    expect(buildClaudeArgs(base, 'c')).not.toContain('--permission-mode');
  });

  it('read-only workers use plan mode whatever the pane mode is', () => {
    for (const permissionMode of ['ask', 'auto', 'acceptEdits', 'bypass'] as const) {
      const a = buildClaudeArgs({ ...base, permissionMode, readOnly: true }, 'c');
      expect(a.join(' ')).toContain('--permission-mode plan');
      expect(a.filter((x) => x === '--permission-mode')).toHaveLength(1);
    }
  });

  it('adds model, resume and system prompt as separate argv entries', () => {
    const a = buildClaudeArgs({ ...base, model: 'opus', resumeSessionId: 'sid', systemPrompt: 'be brief; "quoted"' }, 'c');
    expect(a.slice(-6)).toEqual(['--model', 'opus', '--resume', 'sid', '--append-system-prompt', 'be brief; "quoted"']);
  });
});

describe('MCP config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quadro-args-'));
  process.env['QUADRO_DATA_DIR'] = dir;
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('contains only variable references, never the secret', () => {
    const json = mcpConfigJson(base.mcp);
    expect(json).not.toContain('secret-token');
    const cfg = JSON.parse(json) as { mcpServers: { quadro: { command: string; env: Record<string, string> } } };
    expect(cfg.mcpServers.quadro.command).toBe('node');
    expect(cfg.mcpServers.quadro.env).toEqual({ QUADRO_URL: '${QUADRO_URL}', QUADRO_PANE_TOKEN: '${QUADRO_PANE_TOKEN}' });
  });

  it('writes under run/ and removes the file', () => {
    const p = writeMcpConfig('pane_x', base.mcp);
    expect(p).toBe(join(dir, 'run', 'pane_x.mcp.json'));
    expect(readFileSync(p, 'utf8')).not.toContain('secret-token');
    removeMcpConfig('pane_x');
    expect(existsSync(p)).toBe(false);
    removeMcpConfig('pane_x'); // idempotent
  });
});
