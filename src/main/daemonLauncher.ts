import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { daemonInfoPath, tokenPath } from '../daemon/config/paths.js';
import { loadManifest, verifyNodeDir } from './nodeManifest.js';

const run = promisify(execFile);
const MIN_NODE = [24, 13] as const;

export interface DaemonEndpoint {
  port: number;
  token: string;
}

export class DaemonStartError extends Error {}

async function readEndpoint(): Promise<DaemonEndpoint | undefined> {
  try {
    const info = JSON.parse(await readFile(daemonInfoPath(), 'utf8')) as { port?: number; pid?: number };
    const token = (await readFile(tokenPath(), 'utf8')).trim();
    if (!Number.isInteger(info.port) || token === '') return undefined;
    const res = await fetch(`http://127.0.0.1:${info.port}/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { pid?: number };
    if (body.pid !== info.pid) return undefined;
    return { port: info.port as number, token };
  } catch {
    return undefined;
  }
}

/**
 * Packaged builds ship the daemon outside the asar, in resources/node/daemon (electron-builder extraResources);
 * in dev it sits next to the bundled main process in out/daemon.
 */
export function resolveDaemonEntry(resourcesPath: string | undefined, devDir: string, exists: (p: string) => boolean = existsSync): string {
  if (resourcesPath) {
    const packaged = join(resourcesPath, 'node', 'daemon', 'index.mjs');
    if (exists(packaged)) return packaged;
  }
  return join(devDir, '../daemon/index.mjs');
}

export function parseNodeVersion(out: string): [number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)/.exec(out.trim());
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

export function isSupportedNode(v: [number, number]): boolean {
  return v[0] > MIN_NODE[0] || (v[0] === MIN_NODE[0] && v[1] >= MIN_NODE[1]);
}

/**
 * Packaged builds run the daemon on the Node shipped in resources/node/node.exe and never fall back to the
 * system Node; in dev, the system Node from PATH (>= 24.13).
 */
export async function resolveNode(
  resourcesPath: string | undefined,
  isPackaged: boolean,
  exists: (p: string) => boolean = existsSync,
  findSystemNode: () => Promise<string> = findNode,
): Promise<string> {
  if (!isPackaged) return findSystemNode();
  const exe = join(resourcesPath ?? '', 'node', 'node.exe');
  if (!resourcesPath || !exists(exe)) {
    throw new DaemonStartError(`O Node embutido do Quadro não foi encontrado (${exe}). Reinstale o Quadro.`);
  }
  return exe;
}

/** Formats an integrity failure (up to 10 files) for the user. */
export function integrityMessage(r: { mismatched: string[]; missing: string[]; extra: string[] }): string {
  const lines = [
    ...r.mismatched.map((f) => `alterado: ${f}`),
    ...r.missing.map((f) => `faltando: ${f}`),
    ...r.extra.map((f) => `a mais: ${f}`),
  ];
  const shown = lines.slice(0, 10);
  if (lines.length > shown.length) shown.push(`… e mais ${lines.length - shown.length}`);
  return `Os arquivos do Quadro em resources\\node não conferem com o instalador:\n${shown.join('\n')}\n\nReinstale o Quadro.`;
}

async function findNode(): Promise<string> {
  let candidates: string[] = [];
  try {
    const { stdout } = await run('where', ['node'], { windowsHide: true });
    candidates = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    /* handled below */
  }
  for (const exe of candidates) {
    try {
      const { stdout } = await run(exe, ['--version'], { windowsHide: true });
      const v = parseNodeVersion(stdout);
      if (v && isSupportedNode(v)) return exe;
    } catch {
      /* try the next one */
    }
  }
  throw new DaemonStartError(`Node.js ${MIN_NODE[0]}.${MIN_NODE[1]} ou superior não foi encontrado no PATH. Instale o Node 24 e abra o Quadro de novo.`);
}

/** Returns a running daemon's endpoint, starting a detached daemon when needed. */
export async function ensureDaemon(isPackaged: boolean): Promise<DaemonEndpoint> {
  const existing = await readEndpoint();
  if (existing) return existing;

  const node = await resolveNode(process.resourcesPath, isPackaged);
  if (isPackaged) {
    let manifest;
    try {
      manifest = await loadManifest();
    } catch (e) {
      throw new DaemonStartError(`O manifesto do Node embutido não pôde ser lido (${String(e)}). Reinstale o Quadro.`);
    }
    const check = await verifyNodeDir(join(process.resourcesPath, 'node'), manifest);
    if (!check.ok) throw new DaemonStartError(integrityMessage(check));
  }
  const entry = resolveDaemonEntry(process.resourcesPath, import.meta.dirname);
  const child = spawn(node, ['--disable-warning=ExperimentalWarning', entry], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();

  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 200));
    const ep = await readEndpoint();
    if (ep) return ep;
  }
  throw new DaemonStartError('O daemon do Quadro não respondeu em 10 s. Veja os logs em %APPDATA%\\Quadro\\logs.');
}
