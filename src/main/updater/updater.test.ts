import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentActivity } from './agentActivity.js';
import { GhError, type GhRunner } from './gh.js';
import { IDLE_BEFORE_INSTALL_MS, Updater, type UpdaterDeps } from './updater.js';

const PAYLOAD = 'instalador falso';
const GOOD = createHash('sha256').update(PAYLOAD).digest('hex');

function release(version: string, digest: string | null = GOOD, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    tagName: `v${version}`,
    name: `Quadro ${version}`,
    publishedAt: '2026-11-24T00:00:00Z',
    body: `notas ${version}`,
    isPrerelease: false,
    assets: [{ name: 'Quadro-Setup.exe', ...(digest && { digest: `sha256:${digest}` }) }],
    ...extra,
  });
}

/** Fake gh: `view` answers the current release JSON; `download` writes PAYLOAD into the -D folder. */
function fakeGh(view: () => string | Error, payload = PAYLOAD): GhRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = (async (args: string[]) => {
    calls.push(args);
    if (args[1] === 'view') {
      const v = view();
      if (v instanceof Error) throw v;
      return v;
    }
    const dir = args[args.indexOf('-D') + 1] as string;
    writeFileSync(join(dir, 'Quadro-Setup.exe'), payload);
    return '';
  }) as GhRunner & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

let root: string;
let busy: number;
let installed: string[];

function make(gh: GhRunner, over: Partial<UpdaterDeps> = {}): Updater {
  return new Updater({
    current: '0.5.0',
    gh,
    downloadDir: (tag) => join(root, 'dl', tag),
    settingsFile: join(root, 'updates.json'),
    busyAgents: () => busy,
    runInstaller: async (p) => {
      installed.push(p);
    },
    now: () => 1000,
    ...over,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quadro-upd-'));
  busy = 0;
  installed = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Updater.check', () => {
  it('reports up-to-date when the latest release is not newer', async () => {
    const u = make(fakeGh(() => release('0.5.0')));
    const s = await u.check();
    expect(s).toMatchObject({ status: 'up-to-date', lastCheckedAt: 1000 });
    expect(s.latest).toBeUndefined();
  });

  it('downloads a newer release, checks the digest and becomes ready', async () => {
    const gh = fakeGh(() => release('0.5.1'));
    const u = make(gh);
    const seen: string[] = [];
    u.onChange((s) => seen.push(s.status));
    const s = await u.check();
    expect(s).toMatchObject({ status: 'ready', latest: '0.5.1', notes: 'notas 0.5.1' });
    expect(seen).toEqual(['checking', 'available', 'downloading', 'ready']);
    expect(gh.calls[1]).toEqual(expect.arrayContaining(['download', 'v0.5.1', '-p', 'Quadro-Setup.exe', '--clobber']));
    expect(u.downloadedFile()).toBe(join(root, 'dl', 'v0.5.1', 'Quadro-Setup.exe'));
  });

  it('deletes the file and errors when the digest does not match', async () => {
    const u = make(fakeGh(() => release('0.5.1', 'c'.repeat(64))));
    const s = await u.check();
    expect(s.status).toBe('error');
    expect(s.error).toMatch(/SHA-256/);
    expect(existsSync(join(root, 'dl', 'v0.5.1', 'Quadro-Setup.exe'))).toBe(false);
    expect(await u.install({ confirm: true })).toEqual({ result: 'not-ready' });
  });

  it('without a digest it is ready but unverified and never installs', async () => {
    const u = make(fakeGh(() => release('0.5.1', null)));
    expect(await u.check()).toMatchObject({ status: 'ready', unverified: true });
    expect(await u.install({ confirm: true })).toEqual({ result: 'not-ready' });
    expect(installed).toEqual([]);
  });

  it('ignores prereleases', async () => {
    const u = make(fakeGh(() => release('0.6.0', GOOD, { isPrerelease: true })));
    expect((await u.check()).status).toBe('up-to-date');
  });

  it('maps gh errors to messages', async () => {
    const u = make(fakeGh(() => new GhError('gh-auth', 'x')));
    const s = await u.check();
    expect(s.status).toBe('error');
    expect(s.error).toMatch(/gh auth login/);
  });

  it('keeps a downloaded installer on a failed or repeated re-check', async () => {
    let fail = false;
    const gh = fakeGh(() => (fail ? new GhError('network', 'x') : release('0.5.1')));
    const u = make(gh);
    await u.check();
    fail = true;
    expect((await u.check()).status).toBe('ready');
    fail = false;
    expect((await u.check()).status).toBe('ready');
    expect(gh.calls.filter((c) => c[1] === 'download')).toHaveLength(1);
  });
});

describe('Updater.install', () => {
  it('asks for confirmation while agents work, then installs', async () => {
    const u = make(fakeGh(() => release('0.5.1')));
    await u.check();
    busy = 2;
    expect(await u.install()).toEqual({ result: 'needs-confirm', busy: 2 });
    expect(installed).toEqual([]);
    expect(await u.install({ confirm: true })).toEqual({ result: 'installing' });
    expect(installed).toHaveLength(1);
    expect(u.get().status).toBe('installing');
  });

  it('goes back to ready with an error when the installer cannot start', async () => {
    const u = make(fakeGh(() => release('0.5.1')), {
      runInstaller: () => Promise.reject(new Error('spawn falhou')),
    });
    await u.check();
    await u.install();
    expect(u.get()).toMatchObject({ status: 'ready', error: expect.stringMatching(/spawn falhou/) });
  });
});

describe('scheduled install', () => {
  it('auto on: downloads to scheduled and installs after 60 s without busy agents', async () => {
    vi.useFakeTimers();
    busy = 1;
    const u = make(fakeGh(() => release('0.5.1')));
    u.setAuto(true);
    expect(JSON.parse(readFileSync(join(root, 'updates.json'), 'utf8'))).toEqual({ auto: true });
    await u.check();
    expect(u.get().status).toBe('scheduled');
    vi.advanceTimersByTime(IDLE_BEFORE_INSTALL_MS * 2);
    expect(installed).toEqual([]);
    busy = 0;
    u.agentsChanged();
    vi.advanceTimersByTime(IDLE_BEFORE_INSTALL_MS - 1);
    busy = 1;
    u.agentsChanged(); // an agent started again: the 60 s restart
    busy = 0;
    u.agentsChanged();
    vi.advanceTimersByTime(IDLE_BEFORE_INSTALL_MS - 1);
    expect(installed).toEqual([]);
    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(installed).toHaveLength(1);
  });

  it('does not retry on its own a version whose last install did not finish', async () => {
    vi.useFakeTimers();
    writeFileSync(join(root, 'updates.json'), JSON.stringify({ auto: true }));
    const u = make(fakeGh(() => release('0.5.1')), { failedInstall: { version: '0.5.1', log: 'C:/x/install.log' } });
    await u.check();
    expect(u.get().status).toBe('ready');
    expect(u.get().error).toContain('C:/x/install.log');
    vi.advanceTimersByTime(IDLE_BEFORE_INSTALL_MS * 3);
    expect(installed).toEqual([]);
    expect(await u.install()).toEqual({ result: 'installing' });
    expect(installed).toHaveLength(1);
    u.dispose();
  });

  it('cancel goes back to ready; auto is read back from disk', async () => {
    busy = 1;
    const u = make(fakeGh(() => release('0.5.1')));
    await u.check();
    expect(u.schedule().status).toBe('scheduled');
    expect(u.cancelSchedule().status).toBe('ready');
    u.setAuto(true);
    expect(make(fakeGh(() => release('0.5.0'))).get().auto).toBe(true);
    u.dispose();
  });
});

describe('AgentActivity', () => {
  const evt = (paneId: string, status: string): string =>
    JSON.stringify({ t: 'evt', topic: 'agent.event', data: { paneId, event: { type: 'status', status } } });

  it('counts working and awaiting_approval agents', () => {
    const a = new AgentActivity();
    a.replaceAll([
      ['p1', 'idle'],
      ['p2', 'working'],
    ]);
    expect(a.busyCount()).toBe(1);
    expect(a.applyFrame(evt('p1', 'awaiting_approval'))).toBe(true);
    expect(a.applyFrame(evt('p1', 'awaiting_approval'))).toBe(false);
    expect(a.busyCount()).toBe(2);
    expect(a.applyFrame(JSON.stringify({ t: 'evt', topic: 'pane.deleted', data: { id: 'p2' } }))).toBe(true);
    expect(a.busyCount()).toBe(1);
    expect(a.applyFrame(JSON.stringify({ t: 'evt', topic: 'agent.event', data: { paneId: 'p1', event: { type: 'text' } } }))).toBe(false);
    expect(a.applyFrame('{"t":"res","id":1}')).toBe(false);
  });
});
