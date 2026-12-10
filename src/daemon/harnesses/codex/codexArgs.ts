import type { StartOptions } from '../types.js';
import { MCP_NAME, type CodexTables } from './codexUserConfig.js';

/** A TOML basic string. JSON string escaping is a valid subset (\\, \", \n, \uXXXX). */
export function tomlString(s: string): string {
  return JSON.stringify(s);
}

export function tomlStringArray(items: string[]): string {
  return `[${items.map(tomlString).join(',')}]`;
}

/**
 * `codex app-server` with the `quadro` MCP server injected through `-c` overrides.
 * The pane token is never in argv: `env_vars` only names variables that Codex copies from its own env.
 */
export function buildCodexArgs(mcp: StartOptions['mcp'], off?: CodexTables): string[] {
  return [
    'app-server',
    '-c',
    `mcp_servers.quadro.command=${tomlString(mcp.command)}`,
    '-c',
    `mcp_servers.quadro.args=${tomlStringArray(mcp.args)}`,
    '-c',
    `mcp_servers.quadro.env_vars=${tomlStringArray(Object.keys(mcp.env))}`,
    // wait_* tools block for minutes (Codex's default MCP tool timeout is 60 s) and permission prompts wait for the user.
    '-c',
    'mcp_servers.quadro.tool_timeout_sec=86400',
    // Lean pane: the user's own servers and plugins are turned off for this process only (config.toml is untouched).
    ...(off?.mcpServers ?? []).filter((n) => MCP_NAME.test(n) && n !== 'quadro').flatMap((n) => ['-c', `mcp_servers.${n}.enabled=false`]),
    ...(off?.plugins ?? []).flatMap((id) => ['-c', `plugins.${tomlString(id)}.enabled=false`]),
  ];
}

export interface CodexPolicy {
  approvalPolicy: 'on-request' | 'never';
  sandbox: 'workspace-write' | 'danger-full-access' | 'read-only';
  /** File-change approvals are accepted without asking the user. */
  autoAcceptEdits: boolean;
  /** Command approvals are accepted unless the command looks destructive (`auto` mode). */
  autoAcceptSafeCommands?: boolean;
}

export function codexPolicy(mode: StartOptions['permissionMode'], readOnly = false): CodexPolicy {
  if (readOnly) return { approvalPolicy: 'never', sandbox: 'read-only', autoAcceptEdits: false };
  switch (mode) {
    case 'auto':
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write', autoAcceptEdits: true, autoAcceptSafeCommands: true };
    case 'bypass':
      return { approvalPolicy: 'never', sandbox: 'danger-full-access', autoAcceptEdits: false };
    case 'acceptEdits':
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write', autoAcceptEdits: true };
    case 'ask':
      return { approvalPolicy: 'on-request', sandbox: 'workspace-write', autoAcceptEdits: false };
  }
}

/** Fixed fallback; the live list comes from `model/list`. */
export const CODEX_FALLBACK_MODELS: string[] = ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'];
