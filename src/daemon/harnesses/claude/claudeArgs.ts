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
    // Lean: only the `quadro` server (also drops the claude.ai connectors) and no skills or slash commands.
    ...(opts.lean ? ['--strict-mcp-config', '--disable-slash-commands'] : []),
    '--permission-prompt-tool',
    PERMISSION_TOOL,
    // Our own tools never need the user's OK: the pane's role already decides what it may call.
    // `=` form: the flag is variadic and would swallow the next arguments.
    `--allowedTools=${QUADRO_TOOLS}`,
    // Its question box has no UI in headless mode: the answer always comes back empty.
    '--disallowedTools=AskUserQuestion',
  ];
  // Protected paths: one deny rule per glob; it holds in every permission mode, bypass included. Anchored at the cwd.
  for (const rule of claudeDenyRules(opts.protectedPaths ?? [])) args.push(`--disallowedTools=${rule}`);
  if (opts.readOnly) args.push('--permission-mode', 'plan');
  else if (opts.permissionMode === 'auto') args.push('--permission-mode', 'auto');
  else if (opts.permissionMode === 'acceptEdits') args.push('--permission-mode', 'acceptEdits');
  else if (opts.permissionMode === 'bypass') args.push('--permission-mode', 'bypassPermissions');
  if (opts.model) args.push('--model', opts.model);
  if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId);
  if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
  return args;
}

/** One `Edit(/<glob>)` per protected glob (Claude applies it to Edit, MultiEdit, Write and NotebookEdit). */
export function claudeDenyRules(groups: readonly { name: string; paths: readonly string[] }[]): string[] {
  const out = new Set<string>();
  for (const g of groups) {
    for (const raw of g.paths) {
      const glob = raw.replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
      if (glob !== '' && !/[()]/.test(glob)) out.add(`Edit(/${glob})`);
    }
  }
  return [...out];
}

/** The two refusals a deny rule produces (see the spike in the 0.8 Spec): Edit/Write and Bash. */
export function isDenialText(text: string | undefined): boolean {
  if (!text) return false;
  return /is in a directory that is denied by your permission settings|Permission to use .{1,2000}? has been denied/i.test(text);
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
