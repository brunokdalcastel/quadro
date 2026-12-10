import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '../../log.js';

/** MCP servers and plugins the user enabled in Codex's own config; a lean pane turns them off for its process. */
export interface CodexTables {
  mcpServers: string[];
  plugins: string[];
}

/** Names that can go into a `-c mcp_servers.<name>...` key without quoting. */
export const MCP_NAME = /^[A-Za-z0-9_-]+$/;

export function codexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['CODEX_HOME'] || join(homedir(), '.codex'), 'config.toml');
}

/**
 * Top-level `[mcp_servers.<name>]` and `[plugins."<id>"]` table headers. Sub-tables (`.env`, `.tools.x`) and
 * comments are ignored, and `quadro` is never listed: Quadro injects that server itself.
 */
export function parseCodexTables(toml: string): CodexTables {
  const mcp = new Set<string>();
  const plugins = new Set<string>();
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^\[mcp_servers\.([A-Za-z0-9_-]+)\]$/.exec(line);
    if (m?.[1] && m[1] !== 'quadro') mcp.add(m[1]);
    const p = /^\[plugins\."([^"\\]+)"\]$/.exec(line);
    if (p?.[1]) plugins.add(p[1]);
  }
  return { mcpServers: [...mcp], plugins: [...plugins] };
}

/** Reads the user's Codex config; any failure means "nothing to turn off" (lean then changes nothing). */
export function readCodexTables(log: Logger, env: NodeJS.ProcessEnv = process.env): CodexTables {
  const path = codexConfigPath(env);
  try {
    return parseCodexTables(readFileSync(path, 'utf8'));
  } catch (e) {
    log.warn('codex config not readable; lean pane keeps the user MCP servers', { path, err: e instanceof Error ? e.message : String(e) });
    return { mcpServers: [], plugins: [] };
  }
}
