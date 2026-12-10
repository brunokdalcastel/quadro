import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '../../config/paths.js';
import type { StartOptions } from '../types.js';

export const PERMISSION_TOOL = 'mcp__quadro__permission_prompt';
/** Every tool of the `quadro` MCP server. */
export const QUADRO_TOOLS = 'mcp__quadro';

/** Never passes `--bare`: it would skip the user's login and settings. */
export function buildClaudeArgs(opts: StartOptions, mcpConfigFile: string): string[] {
  const args = [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--mcp-config',
    mcpConfigFile,
    '--permission-prompt-tool',
    PERMISSION_TOOL,
    // Our own tools never need the user's OK: the pane's role already decides what it may call.
    // `=` form: the flag is variadic and would swallow the next arguments.
    `--allowedTools=${QUADRO_TOOLS}`,
    // Its question box has no UI in headless mode: the answer always comes back empty.
    '--disallowedTools=AskUserQuestion',
  ];
  if (opts.readOnly) args.push('--permission-mode', 'plan');
  else if (opts.permissionMode === 'auto') args.push('--permission-mode', 'auto');
  else if (opts.permissionMode === 'acceptEdits') args.push('--permission-mode', 'acceptEdits');
  else if (opts.permissionMode === 'bypass') args.push('--permission-mode', 'bypassPermissions');
  if (opts.model) args.push('--model', opts.model);
  if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId);
  if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
  return args;
}

export function mcpConfigPath(paneId: string): string {
  return join(dataDir(), 'run', `${paneId}.mcp.json`);
}

/** The file holds only `${VAR}` references; the secret stays in the process env. */
export function mcpConfigJson(mcp: StartOptions['mcp']): string {
  return JSON.stringify({
    mcpServers: {
      quadro: {
        command: mcp.command,
        args: mcp.args,
        env: { QUADRO_URL: '${QUADRO_URL}', QUADRO_PANE_TOKEN: '${QUADRO_PANE_TOKEN}' },
      },
    },
  });
}

export function writeMcpConfig(paneId: string, mcp: StartOptions['mcp']): string {
  const p = mcpConfigPath(paneId);
  mkdirSync(join(dataDir(), 'run'), { recursive: true });
  writeFileSync(p, mcpConfigJson(mcp), { encoding: 'utf8', mode: 0o600 });
  return p;
}

export function removeMcpConfig(paneId: string): void {
  rmSync(mcpConfigPath(paneId), { force: true });
}
