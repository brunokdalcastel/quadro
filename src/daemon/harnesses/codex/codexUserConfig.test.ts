import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { nullLogger } from '../../log.js';
import { codexConfigPath, parseCodexTables, readCodexTables } from './codexUserConfig.js';

const FIXTURE = [
  'model = "x"',
  '# [mcp_servers.fake]',
  '[plugins."github@openai-curated"]',
  'enabled = true',
  '',
  '[mcp_servers.node_repl]',
  'command = "a"',
  '[mcp_servers.node_repl.env]',
  'A = "1"',
  '  [mcp_servers.ai-memory]  ',
  '[mcp_servers.ai-memory.tools.memory_feedback]',
  '[mcp_servers.quadro]',
  '[plugins."github@openai-curated"]',
  '[mcp_servers."quoted name"]',
].join('\r\n');

describe('parseCodexTables', () => {
  it('lists top-level MCP servers and plugins, without sub-tables, comments, duplicates or quadro', () => {
    expect(parseCodexTables(FIXTURE)).toEqual({ mcpServers: ['node_repl', 'ai-memory'], plugins: ['github@openai-curated'] });
  });

  it('returns empty lists for an empty file', () => {
    expect(parseCodexTables('')).toEqual({ mcpServers: [], plugins: [] });
  });
});

describe('codexConfigPath', () => {
  it('honors CODEX_HOME', () => {
    expect(codexConfigPath({ CODEX_HOME: 'D:\\cx' })).toBe(join('D:\\cx', 'config.toml'));
  });
});

describe('readCodexTables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quadro-codexcfg-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the file under CODEX_HOME', () => {
    writeFileSync(join(dir, 'config.toml'), FIXTURE);
    expect(readCodexTables(nullLogger, { CODEX_HOME: dir }).mcpServers).toEqual(['node_repl', 'ai-memory']);
  });

  it('warns and returns empty lists when the file is missing', () => {
    const log = { ...nullLogger, warn: vi.fn() };
    expect(readCodexTables(log, { CODEX_HOME: join(dir, 'nope') })).toEqual({ mcpServers: [], plugins: [] });
    expect(log.warn).toHaveBeenCalledOnce();
  });
});
