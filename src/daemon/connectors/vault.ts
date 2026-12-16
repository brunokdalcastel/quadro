import { spawn } from 'node:child_process';
import type { Logger } from '../log.js';

/**
 * Connector secrets vault (0.11, K2). Values are encrypted with the Windows DPAPI (CurrentUser scope),
 * so only this Windows user can read them back. Electron's safeStorage lives only in the main process,
 * so the daemon calls the same API through a fixed PowerShell script.
 */
export interface Vault {
  protect(values: string[]): Promise<Buffer[]>;
  unprotect(ciphers: Buffer[]): Promise<string[]>;
}

export class VaultError extends Error {
  readonly code = 'VAULT_UNAVAILABLE';
  constructor(message: string) {
    super(message);
  }
}

export const VAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * Constant script: it never contains data. The request (`{ op, items }`, items in base64)
 * comes through stdin and the answer (a JSON array of base64 strings) goes to stdout.
 * It is passed with -EncodedCommand because `-Command -` would read the data as script lines.
 */
export const DPAPI_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
$out = @(foreach ($v in $req.items) {
  $b = [Convert]::FromBase64String($v)
  if ($req.op -eq 'protect') { $r = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, $scope) }
  else { $r = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, $scope) }
  [Convert]::ToBase64String($r)
})
[Console]::Out.Write((ConvertTo-Json -InputObject @($out) -Compress))`;

const ENCODED_SCRIPT = Buffer.from(DPAPI_SCRIPT, 'utf16le').toString('base64');

export interface DpapiVaultOptions {
  /** Defaults to `powershell.exe` (Windows PowerShell 5.1, always present on Windows 11). */
  exe?: string;
  timeoutMs?: number;
}

export function createDpapiVault(log: Logger, opts: DpapiVaultOptions = {}): Vault {
  const exe = opts.exe ?? 'powershell.exe';
  const timeoutMs = opts.timeoutMs ?? VAULT_TIMEOUT_MS;

  function run(op: 'protect' | 'unprotect', items: string[]): Promise<string[]> {
    if (items.length === 0) return Promise.resolve([]);
    const started = Date.now();
    return new Promise<string[]>((resolve, reject) => {
      let settled = false;
      const fail = (why: string): void => {
        if (settled) return;
        settled = true;
        log.warn('vault call failed', { op, count: items.length, why });
        reject(new VaultError(`could not open the vault (${why})`));
      };
      let child;
      try {
        child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED_SCRIPT], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : 'spawn failed');
        return;
      }
      const out: Buffer[] = [];
      let outBytes = 0;
      let errText = '';
      const timer = setTimeout(() => {
        child.kill();
        fail('timeout');
      }, timeoutMs);
      child.stdout.on('data', (d: Buffer) => {
        outBytes += d.length;
        if (outBytes > MAX_OUTPUT_BYTES) {
          child.kill();
          fail('output too large');
          return;
        }
        out.push(d);
      });
      // stderr is only used to decide failure; it is not logged (it could echo input on odd errors).
      child.stderr.on('data', (d: Buffer) => {
        if (errText.length < 2048) errText += d.toString('utf8');
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        fail(e.message);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (settled) return;
        if (code !== 0) {
          fail(`exit ${code}`);
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(Buffer.concat(out).toString('utf8'));
        } catch {
          fail('unreadable answer');
          return;
        }
        if (!Array.isArray(parsed) || parsed.length !== items.length || !parsed.every((x) => typeof x === 'string')) {
          fail('unexpected answer');
          return;
        }
        settled = true;
        log.info('vault call', { op, count: items.length, ms: Date.now() - started });
        resolve(parsed as string[]);
      });
      child.stdin.on('error', () => {
        /* reported through 'close' */
      });
      child.stdin.end(JSON.stringify({ op, items }));
    });
  }

  return {
    async protect(values) {
      const res = await run('protect', values.map((v) => Buffer.from(v, 'utf8').toString('base64')));
      return res.map((b) => Buffer.from(b, 'base64'));
    },
    async unprotect(ciphers) {
      const res = await run('unprotect', ciphers.map((c) => c.toString('base64')));
      return res.map((b) => Buffer.from(b, 'base64').toString('utf8'));
    },
  };
}

const MEMORY_MAGIC = Buffer.from('QTV1');
const MEMORY_KEY = Buffer.from('quadro-test-vault-key');

/** Test-only vault (XOR with a fixed key). Never selected in production; see {@link createVault}. */
export function createMemoryVault(): Vault {
  const xor = (b: Buffer): Buffer => Buffer.from(b.map((x, i) => x ^ (MEMORY_KEY[i % MEMORY_KEY.length] as number)));
  return {
    protect: async (values) => values.map((v) => Buffer.concat([MEMORY_MAGIC, xor(Buffer.from(v, 'utf8'))])),
    unprotect: async (ciphers) =>
      ciphers.map((c) => {
        if (!c.subarray(0, MEMORY_MAGIC.length).equals(MEMORY_MAGIC)) throw new VaultError('could not open the vault (not a test cipher)');
        return xor(c.subarray(MEMORY_MAGIC.length)).toString('utf8');
      }),
  };
}

/** DPAPI on Windows; the memory vault only with `QUADRO_TEST_VAULT=1` (tests). Elsewhere every call fails closed. */
export function createVault(log: Logger, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Vault {
  if (env['QUADRO_TEST_VAULT'] === '1') return createMemoryVault();
  if (platform === 'win32') return createDpapiVault(log);
  return {
    protect: () => Promise.reject(new VaultError('the vault is only available on Windows')),
    unprotect: () => Promise.reject(new VaultError('the vault is only available on Windows')),
  };
}
