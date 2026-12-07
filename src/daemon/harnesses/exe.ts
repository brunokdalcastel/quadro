import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentKind } from './types.js';

export const STDERR_CAP = 64 * 1024;

const EXE_NAMES: Record<AgentKind, string> = { claude: 'claude', codex: 'codex', agy: 'agy' };

export function defaultExePath(kind: AgentKind, env: NodeJS.ProcessEnv = process.env): string {
  // A process started with a trimmed environment may lack USERPROFILE/LOCALAPPDATA: fall back to the OS.
  const home = env['USERPROFILE'] || homedir();
  const local = env['LOCALAPPDATA'] || join(home, 'AppData', 'Local');
  switch (kind) {
    case 'claude':
      return join(home, '.local', 'bin', 'claude.exe');
    case 'codex':
      return join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
    case 'agy':
      return join(local, 'agy', 'bin', 'agy.exe');
  }
}

export interface ResolveDeps {
  /** Value of the `agent.<kind>.path` setting. */
  setting?: string | undefined;
  exists?: (p: string) => boolean;
  where?: (name: string) => string | undefined;
  env?: NodeJS.ProcessEnv;
}

/**
 * First real `.exe` in `where` output. Agents are spawned without a shell, so npm shims (the extensionless
 * shell script, `.cmd`, `.ps1`) cannot run and would fail with ENOENT.
 */
export function pickExe(whereOutput: string): string | undefined {
  return whereOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /\.exe$/i.test(l));
}

function whereExe(name: string): string | undefined {
  try {
    const out = execFileSync('where', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return pickExe(out);
  } catch {
    return undefined;
  }
}

/** settings → default install path → `where`. Throws a clear error if nothing is found. */
export function resolveAgentExe(kind: AgentKind, deps: ResolveDeps = {}): string {
  const exists = deps.exists ?? existsSync;
  if (deps.setting && deps.setting.length > 0) {
    if (exists(deps.setting)) return deps.setting;
    throw new Error(`configured ${kind} path does not exist: ${deps.setting}`);
  }
  const def = defaultExePath(kind, deps.env);
  if (exists(def)) return def;
  const found = (deps.where ?? whereExe)(EXE_NAMES[kind]);
  if (found) return found;
  throw new Error(`${kind} executable not found (tried ${def} and PATH); set agent.${kind}.path in settings`);
}

export interface AgentCommand {
  exe: string;
  /** Arguments that go before the CLI's own (the script path when a test fake runs on Node). */
  prefixArgs: string[];
}

/**
 * Like `resolveAgentExe`, but a `.mjs` setting runs as `process.execPath <script>` when the daemon was started
 * with QUADRO_TEST_AGENT_SCRIPTS=1 (the E2E uses fake CLIs). Without the variable, a `.mjs` path is refused.
 */
export function resolveAgentCommand(kind: AgentKind, deps: ResolveDeps = {}): AgentCommand {
  if (deps.setting && /\.mjs$/i.test(deps.setting)) {
    const env = deps.env ?? process.env;
    if (env['QUADRO_TEST_AGENT_SCRIPTS'] !== '1') throw new Error(`only .exe paths are supported for ${kind}: ${deps.setting}`);
    const exists = deps.exists ?? existsSync;
    if (!exists(deps.setting)) throw new Error(`configured ${kind} path does not exist: ${deps.setting}`);
    return { exe: process.execPath, prefixArgs: [deps.setting] };
  }
  return { exe: resolveAgentExe(kind, deps), prefixArgs: [] };
}

/** Spawns the resolved command with the CLI's arguments after the prefix. */
export function spawnAgentCommand(cmd: AgentCommand, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): SpawnedAgent {
  return spawnAgent(cmd.exe, [...cmd.prefixArgs, ...args], opts);
}

export interface SpawnedAgent {
  child: ChildProcess;
  /** Last STDERR_CAP bytes of stderr. */
  stderrTail(): string;
}

export function spawnAgent(exe: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): SpawnedAgent {
  const child = spawn(exe, args, {
    cwd: opts.cwd,
    env: opts.env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let tail: Buffer = Buffer.alloc(0);
  child.stderr?.on('data', (d: Buffer) => {
    tail = Buffer.concat([tail, d]);
    if (tail.length > STDERR_CAP) tail = tail.subarray(tail.length - STDERR_CAP);
  });
  return { child, stderrTail: () => tail.toString('utf8') };
}
