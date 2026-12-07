import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { nullLogger } from '../src/daemon/log.js';
import { PtyManager } from '../src/daemon/pty/ptyManager.js';
import { listShells } from '../src/daemon/pty/shells.js';

const run = promisify(execFile);
const cmd = process.env['ComSpec'] ?? 'cmd.exe';

function makeManager() {
  const out: Record<string, string> = {};
  const exits: Record<string, number> = {};
  const mgr = new PtyManager(
    {
      onOutput: (id, d) => (out[id] = (out[id] ?? '') + d),
      onExit: (id, c) => (exits[id] = c),
    },
    nullLogger,
  );
  return { mgr, out, exits };
}

async function until(fn: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condition not met');
}

describe.skipIf(process.platform !== 'win32')('PtyManager', () => {
  it('lists at least one shell', () => {
    expect(listShells().length).toBeGreaterThan(0);
  });

  it('runs cmd /c echo, emits output and exit', async () => {
    const { mgr, out, exits } = makeManager();
    mgr.open({ paneId: 'p1', shell: cmd, args: ['/c', 'echo quadro-ok'], cwd: process.cwd(), cols: 80, rows: 24 });
    await until(() => 'p1' in exits);
    expect(out['p1']).toContain('quadro-ok');
    const att = await mgr.attach('p1');
    expect(att?.alive).toBe(false);
    expect(att?.snapshot).toContain('quadro-ok');
    await mgr.closeAll();
  });

  it('types the initial command after the first output', async () => {
    const { mgr, out } = makeManager();
    mgr.open({ paneId: 'p2', shell: cmd, cwd: process.cwd(), cols: 80, rows: 24, command: 'echo from-command' });
    await until(() => (out['p2'] ?? '').split('from-command').length > 2); // typed echo + result
    await mgr.closeAll();
  });

  it('waitForPattern resolves on output and rejects on timeout', async () => {
    const { mgr } = makeManager();
    mgr.open({ paneId: 'p3', shell: cmd, cwd: process.cwd(), cols: 80, rows: 24 });
    const hit = mgr.waitForPattern('p3', /ready-\d+/, 10_000);
    mgr.input('p3', 'echo ready-42\r');
    expect(await hit).toBe('ready-42');
    await expect(mgr.waitForPattern('p3', /never-appears/, 300)).rejects.toThrow('timeout');
    const read = await mgr.readLines('p3');
    expect(read?.text).toContain('ready-42');
    await mgr.closeAll();
  });

  it('close kills the whole process tree', async () => {
    const { mgr } = makeManager();
    const marker = '127.0.0.77';
    const script = `@(Get-CimInstance Win32_Process -Filter "Name='PING.EXE'" | Where-Object { $_.CommandLine -like "*${marker}*" }).Count`;
    const pings = async (): Promise<number> => {
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', script]);
      return Number(stdout.trim());
    };
    mgr.open({ paneId: 'p4', shell: cmd, cwd: process.cwd(), cols: 80, rows: 24 });
    mgr.input('p4', `ping -t ${marker}\r`);
    await until(async () => (await pings()) > 0, 15_000);
    await mgr.close('p4');
    await until(async () => (await pings()) === 0, 15_000);
    expect(mgr.has('p4')).toBe(false);
  }, 40_000);
});
