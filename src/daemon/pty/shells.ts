import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface ShellInfo {
  id: string;
  name: string;
  path: string;
}

/** Resolves an executable name against PATH. */
export function findOnPath(exe: string, pathEnv: string = process.env['PATH'] ?? process.env['Path'] ?? ''): string | undefined {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function gitBashPath(): string | undefined {
  const local = process.env['LOCALAPPDATA'];
  const roots = [process.env['ProgramFiles'], process.env['ProgramW6432'], local ? join(local, 'Programs') : undefined];
  for (const root of roots) {
    if (!root) continue;
    const p = join(root, 'Git', 'bin', 'bash.exe');
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** Shells available on this machine, in preference order. */
export function listShells(): ShellInfo[] {
  const out: ShellInfo[] = [];
  const add = (id: string, name: string, path: string | undefined): void => {
    if (path) out.push({ id, name, path });
  };
  const comSpec = process.env['ComSpec'];
  add('pwsh', 'PowerShell 7', findOnPath('pwsh.exe'));
  add('powershell', 'Windows PowerShell', findOnPath('powershell.exe'));
  add('cmd', 'Command Prompt', comSpec && existsSync(comSpec) ? comSpec : findOnPath('cmd.exe'));
  add('gitbash', 'Git Bash', gitBashPath());
  return out;
}

/** pwsh.exe if it is on PATH, else powershell.exe. */
export function defaultShell(): ShellInfo {
  const shells = listShells();
  const pick = shells.find((s) => s.id === 'pwsh') ?? shells.find((s) => s.id === 'powershell') ?? shells.find((s) => s.id === 'cmd');
  return pick ?? { id: 'powershell', name: 'Windows PowerShell', path: 'powershell.exe' };
}

/** Accepts a known shell id ("pwsh", "cmd", ...) or an executable path/name. */
export function resolveShell(shell: string): string {
  return listShells().find((s) => s.id === shell)?.path ?? shell;
}
