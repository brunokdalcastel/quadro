import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import type { Store } from '../store/index.js';
import { resolveAgentCommand } from '../harnesses/exe.js';
import type { AgentKind } from '../harnesses/types.js';

const run = promisify(execFile);
export const CLI_KINDS: AgentKind[] = ['claude', 'codex', 'agy'];

export interface CliStatus {
  kind: AgentKind;
  found: boolean;
  path?: string;
  version?: string;
  /** Path saved in settings (empty = automatic). */
  custom?: string;
  error?: string;
}

export const settingKey = (kind: AgentKind): string => `agent.${kind}.path`;

/** First line of `<exe> --version`, or undefined if it does not answer in time. */
async function versionOf(exe: string): Promise<string | undefined> {
  try {
    const { stdout } = await run(exe, ['--version'], { timeout: 8000, windowsHide: true });
    return stdout.trim().split(/\r?\n/)[0]?.slice(0, 120) || undefined;
  } catch {
    return undefined;
  }
}

export async function cliStatus(store: Store, kind: AgentKind): Promise<CliStatus> {
  const custom = store.settings.get<string>(settingKey(kind));
  try {
    const cmd = resolveAgentCommand(kind, { setting: custom });
    // a test fake script (prefixArgs) has no --version
    const path = cmd.prefixArgs[0] ?? cmd.exe;
    const version = cmd.prefixArgs.length === 0 ? await versionOf(cmd.exe) : undefined;
    return { kind, found: true, path, ...(version !== undefined && { version }), ...(custom ? { custom } : {}) };
  } catch (e) {
    return { kind, found: false, ...(custom ? { custom } : {}), error: e instanceof Error ? e.message : String(e) };
  }
}

export function allCliStatus(store: Store): Promise<CliStatus[]> {
  return Promise.all(CLI_KINDS.map((k) => cliStatus(store, k)));
}

/** Saves (or clears, with an empty path) the executable used for a CLI. */
export function setCliPath(store: Store, kind: AgentKind, path: string): void {
  const p = path.trim();
  if (p === '') {
    store.settings.delete(settingKey(kind));
    return;
  }
  if (!existsSync(p)) throw new Error('o arquivo não existe');
  store.settings.set(settingKey(kind), p);
}
