import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { StartOptions } from '../types.js';
import { buildClaudeArgs, claudeDenyRules, isDenialText, mcpConfigJson, removeMcpConfig, writeMcpConfig } from './claudeArgs.js';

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

  it('adds the lean flags right after the MCP config only when lean', () => {
    expect(buildClaudeArgs(base, 'c')).not.toContain('--strict-mcp-config');
    expect(buildClaudeArgs(base, 'c')).not.toContain('--disable-slash-commands');
    const a = buildClaudeArgs({ ...base, lean: true }, 'cfg.json');
    const i = a.indexOf('--mcp-config');
    expect(a.slice(i, i + 4)).toEqual(['--mcp-config', 'cfg.json', '--strict-mcp-config', '--disable-slash-commands']);
    expect(a).not.toContain('--bare');
    expect(a.some((x) => x.startsWith('--setting-sources'))).toBe(false);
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

const fixture = (n: string): { content: string; is_error: boolean } =>
  JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'tests', 'fixtures', 'claude', n), 'utf8')) as { content: string; is_error: boolean };

describe('claudeDenyRules / protected paths', () => {
  it('turns each glob into one Edit(/glob) rule, normalised and without duplicates', () => {
    expect(claudeDenyRules([{ name: 'testes', paths: ['**/*.test.*', 'tests\\**', './x/**'] }, { name: 'ci', paths: ['**/*.test.*', '/.github/workflows/**'] }])).toEqual([
      'Edit(/**/*.test.*)',
      'Edit(/tests/**)',
      'Edit(/x/**)',
      'Edit(/.github/workflows/**)',
    ]);
    expect(claudeDenyRules([])).toEqual([]);
  });

  it('puts one --disallowedTools=Edit(...) per rule on the command line, in the = form', () => {
    const a = buildClaudeArgs({ ...base, role: 'worker', protectedPaths: [{ name: 'testes', paths: ['**/tests/**', '**/CLAUDE.md'] }] }, 'c');
    expect(a).toContain('--disallowedTools=Edit(/**/tests/**)');
    expect(a).toContain('--disallowedTools=Edit(/**/CLAUDE.md)');
    expect(buildClaudeArgs(base, 'c').filter((x) => x.includes('Edit('))).toEqual([]);
  });

  it('recognises the two refusals of the spike', () => {
    for (const n of ['denied-edit.json', 'denied-bash.json']) {
      const f = fixture(n);
      expect(f.is_error).toBe(true);
      expect(isDenialText(f.content)).toBe(true);
    }
    expect(isDenialText('Exit code 3\nout')).toBe(false);
    expect(isDenialText('ENOENT: no such file')).toBe(false);
    expect(isDenialText(undefined)).toBe(false);
  });
});
