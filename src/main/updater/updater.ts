// Update state machine (no electron imports, so it runs under Vitest with a fake `gh`).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { GhError, type GhErrorCode, type GhRunner } from './gh.js';
import type { InstallResult, UpdateState, UpdateStatus } from '../../shared/updates.js';
import { RELEASE_FIELDS, SETUP_ASSET, UPDATE_REPO, fileMatchesDigest, isNewerRelease, parseRelease, type ReleaseInfo } from './releases.js';

export type { InstallResult, UpdateState, UpdateStatus };

export interface UpdaterDeps {
  current: string;
  gh: GhRunner;
  /** Folder for one release's installer, e.g. `%TEMP%\quadro-update\<tag>`. */
  downloadDir: (tag: string) => string;
  /** `userData/updates.json`. */
  settingsFile: string;
  /** Agents currently `working` or `awaiting_approval`. */
  busyAgents: () => number;
  /** Stops the daemon, launches the installer detached and quits. Only returns (or throws) on failure. */
  runInstaller: (setupPath: string, version: string) => Promise<void>;
  /** A previous in-app install of this version did not finish: do not retry it on its own. */
  failedInstall?: { version: string; log: string } | undefined;
  now?: () => number;
}

export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
export const IDLE_BEFORE_INSTALL_MS = 60_000;
/** `gh` calls use 30 s; the ~120 MB installer download needs more. */
export const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

const ERROR_TEXT: Record<GhErrorCode, string> = {
  'gh-missing': 'GitHub CLI (gh) não encontrado. Instale o gh e faça login para receber atualizações.',
  'gh-auth': 'O GitHub CLI não está logado. Rode "gh auth login" e tente de novo.',
  network: 'Não foi possível falar com o GitHub. Verifique a conexão e tente de novo.',
  'not-found': 'Nenhuma release encontrada no repositório do Quadro.',
};

function describeError(e: unknown): string {
  if (e instanceof GhError) return ERROR_TEXT[e.code];
  return e instanceof Error ? e.message : String(e);
}

export function readAutoSetting(file: string): boolean {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { auto?: unknown }).auto === true;
  } catch {
    return false;
  }
}

export class Updater {
  private state: UpdateState;
  private setupPath: string | undefined;
  private readonly listeners = new Set<(s: UpdateState) => void>();
  private checkTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: UpdaterDeps) {
    this.now = deps.now ?? Date.now;
    this.state = { current: deps.current, status: 'idle', auto: readAutoSetting(deps.settingsFile) };
  }

  get(): UpdateState {
    return { ...this.state };
  }

  onChange(cb: (s: UpdateState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** First check 30 s after start, then every 6 h. */
  start(): void {
    const loop = (delay: number): void => {
      this.checkTimer = setTimeout(() => {
        void this.check().finally(() => loop(CHECK_EVERY_MS));
      }, delay);
      this.checkTimer.unref?.();
    };
    loop(FIRST_CHECK_MS);
  }

  dispose(): void {
    clearTimeout(this.checkTimer);
    clearTimeout(this.idleTimer);
    this.listeners.clear();
  }

  /** Folder of the downloaded installer (for "Abrir pasta"). */
  downloadedFile(): string | undefined {
    return this.setupPath;
  }

  private set(patch: Partial<UpdateState>, drop: (keyof UpdateState)[] = []): void {
    const next: UpdateState = { ...this.state, ...patch };
    for (const k of drop) delete next[k];
    this.state = next;
    const snap = this.get();
    for (const l of this.listeners) l(snap);
    this.syncIdleTimer();
  }

  async check(): Promise<UpdateState> {
    const s = this.state.status;
    if (s === 'checking' || s === 'downloading' || s === 'installing') return this.get();
    const prev = this.state;
    const keep = prev.status === 'ready' || prev.status === 'scheduled';
    this.set({ status: 'checking' }, ['error']);
    let rel: ReleaseInfo;
    try {
      rel = parseRelease(await this.deps.gh(['release', 'view', '--repo', UPDATE_REPO, '--json', RELEASE_FIELDS]));
    } catch (e) {
      // A failed re-check never throws away an installer that is already downloaded.
      this.set({ status: keep ? prev.status : 'error', error: describeError(e), lastCheckedAt: this.now() });
      return this.get();
    }
    const checkedAt = this.now();
    if (!isNewerRelease(this.deps.current, rel)) {
      this.setupPath = undefined;
      this.set({ status: 'up-to-date', lastCheckedAt: checkedAt }, ['latest', 'notes', 'unverified']);
      return this.get();
    }
    if (keep && prev.latest === rel.version && this.setupPath && existsSync(this.setupPath)) {
      this.set({ status: prev.status, lastCheckedAt: checkedAt, notes: rel.body });
      return this.get();
    }
    this.setupPath = undefined;
    this.set({ status: 'available', latest: rel.version, notes: rel.body, lastCheckedAt: checkedAt }, ['unverified']);
    await this.download(rel);
    return this.get();
  }

  private async download(rel: ReleaseInfo): Promise<void> {
    if (!rel.asset) {
      this.set({ status: 'error', error: `A release ${rel.tag} não tem o ${SETUP_ASSET}.` });
      return;
    }
    const dir = this.deps.downloadDir(rel.tag);
    const file = join(dir, SETUP_ASSET);
    this.set({ status: 'downloading' });
    try {
      mkdirSync(dir, { recursive: true });
      await this.deps.gh(['release', 'download', rel.tag, '--repo', UPDATE_REPO, '-p', SETUP_ASSET, '-D', dir, '--clobber'], {
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
      });
      if (!existsSync(file)) throw new Error('O download terminou sem o instalador.');
      if (rel.asset.sha256 === undefined) {
        this.setupPath = file;
        this.set({ status: 'ready', unverified: true });
        return;
      }
      if (!(await fileMatchesDigest(file, rel.asset.sha256))) {
        rmSync(file, { force: true });
        this.set({ status: 'error', error: 'O instalador baixado não confere com o SHA-256 da release e foi apagado.' });
        return;
      }
      this.setupPath = file;
      const failed = this.deps.failedInstall?.version === rel.version ? this.deps.failedInstall : undefined;
      if (failed) {
        const error = `A instalação da ${rel.version} não terminou da última vez. Clique em "Instalar e reiniciar" para tentar de novo. Log: ${failed.log}`;
        this.set({ status: 'ready', error }, ['unverified']);
        return;
      }
      this.set({ status: this.state.auto ? 'scheduled' : 'ready' }, ['unverified']);
    } catch (e) {
      this.set({ status: 'error', error: describeError(e) });
    }
  }

  async install(opts: { confirm?: boolean } = {}): Promise<InstallResult> {
    const s = this.state.status;
    if ((s !== 'ready' && s !== 'scheduled') || this.state.unverified || !this.setupPath) return { result: 'not-ready' };
    const busy = this.deps.busyAgents();
    if (busy > 0 && !opts.confirm) return { result: 'needs-confirm', busy };
    await this.runInstall();
    return { result: 'installing' };
  }

  /** "Agendar para quando terminarem": installs once every agent has been idle for 60 s. */
  schedule(): UpdateState {
    if (this.state.status === 'ready' && !this.state.unverified) this.set({ status: 'scheduled' });
    return this.get();
  }

  cancelSchedule(): UpdateState {
    if (this.state.status === 'scheduled') this.set({ status: 'ready' });
    return this.get();
  }

  setAuto(auto: boolean): UpdateState {
    try {
      mkdirSync(dirname(this.deps.settingsFile), { recursive: true });
      writeFileSync(this.deps.settingsFile, JSON.stringify({ auto }));
    } catch {
      /* the toggle still applies to this session */
    }
    this.set({ auto });
    if (auto) this.schedule();
    return this.get();
  }

  /** Call whenever an agent status changes. */
  agentsChanged(): void {
    this.syncIdleTimer();
  }

  private syncIdleTimer(): void {
    const waiting = this.state.status === 'scheduled' && this.deps.busyAgents() === 0;
    if (!waiting) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
      return;
    }
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.state.status === 'scheduled' && this.deps.busyAgents() === 0) void this.runInstall();
    }, IDLE_BEFORE_INSTALL_MS);
    this.idleTimer.unref?.();
  }

  private async runInstall(): Promise<void> {
    const path = this.setupPath;
    const version = this.state.latest;
    if (!path || !version) return;
    this.set({ status: 'installing' }, ['error']);
    try {
      await this.deps.runInstaller(path, version);
    } catch (e) {
      this.set({ status: 'ready', error: `Não foi possível iniciar o instalador: ${describeError(e)}` });
    }
  }
}
