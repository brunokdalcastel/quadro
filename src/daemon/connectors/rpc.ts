import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import type {
  Connector,
  ConnectorInputParsed,
  ConnectorListItem,
  ConnectorTestResult,
  ConnectorUpdate,
  ImportApplyResult,
  ImportScanResult,
  RegistrySearchResult,
  RuntimeCheck,
  ToolPolicyValue,
} from '../../shared/connectors.js';
import { codexConfigPath } from '../harnesses/codex/codexUserConfig.js';
import type { Logger } from '../log.js';
import { RpcError, type RpcRouter } from '../server/rpc.js';
import { ConnectorNameTakenError, type ConnectorsRepo } from '../store/repos/connectorsRepo.js';
import type { ConnectorHub } from './hub.js';
import { claudeConfigPath, scanImports, type ScanItem } from './importCli.js';
import { parseMcpServersJson } from './importJson.js';
import { bumpVersionArgs, toConnectorInput, toHit, type RegistryClient } from './registry.js';
import type { Vault } from './vault.js';

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Fields that change how the server runs: editing one stops its running servers. */
const runShape = (c: Pick<Connector, 'command' | 'args' | 'env' | 'secretNames' | 'cwd' | 'fixedCwd' | 'sharing'>): string =>
  JSON.stringify([c.command, c.args, c.env, [...c.secretNames].sort(), c.cwd, c.fixedCwd ?? null, c.sharing]);

/** First line of `where <name>` (Windows), or undefined when it is not on the PATH. */
function whereFirst(name: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('where', [name], { encoding: 'utf8', windowsHide: true, timeout: 5_000 }, (err, stdout) => {
      if (err) return resolve(undefined);
      resolve(stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== ''));
    });
  });
}

export interface ConnectorAdminDeps {
  repo: ConnectorsRepo;
  hub: Pick<ConnectorHub, 'ensure' | 'stop' | 'stopConnector' | 'states' | 'stateOf' | 'stderrOf'>;
  vault: Vault;
  projects: { get(id: string): { path: string } | undefined };
  log: Logger;
  /** Broadcasts `connectors.changed`. */
  changed?: (id?: string) => void;
  now?: () => number;
  where?: (name: string) => Promise<string | undefined>;
  exists?: (path: string) => boolean;
  /** The official MCP Registry (K7). Absent → search answers that it is unavailable. */
  registry?: RegistryClient;
  /** Reads a CLI config file for the import (K9); undefined when it does not exist. Never writes. */
  readText?: (path: string) => string | undefined;
  /** Where `.claude.json` and Codex's `config.toml` are (defaults: the user's own). */
  configPaths?: { claude: string; codex: string };
}

/** A file's text, or undefined when it is missing; other failures (no permission…) are thrown. */
function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/**
 * What the settings screen does with connectors (0.11, K8): the only writer of the catalog.
 * Agents reach connectors through `/control/connectors/*`, which only reads and calls.
 */
export class ConnectorAdmin {
  private readonly now: () => number;

  constructor(private readonly d: ConnectorAdminDeps) {
    this.now = d.now ?? Date.now;
  }

  private need(id: string): Connector {
    const c = this.d.repo.get(id);
    if (!c) throw new RpcError('NOT_FOUND', 'connector not found');
    return c;
  }

  private view(c: Connector, projectId?: string): ConnectorListItem {
    const enabled = projectId !== undefined ? new Set(this.d.repo.projects.enabledFor(projectId)) : undefined;
    return {
      ...c,
      secretsSet: this.d.repo.secrets.listSecretNames(c.id),
      ...this.d.hub.stateOf(c.id),
      ...(enabled && { inProject: enabled.has(c.id) }),
    };
  }

  private changed(id?: string): void {
    try {
      this.d.changed?.(id);
    } catch (e) {
      this.d.log.warn('connectors.changed broadcast failed', { err: errText(e) });
    }
  }

  list(projectId?: string): ConnectorListItem[] {
    return this.d.repo.list().map((c) => this.view(c, projectId));
  }

  get(id: string): ConnectorListItem {
    return this.view(this.need(id));
  }

  async save(id: string | undefined, input: ConnectorInputParsed): Promise<ConnectorListItem> {
    const { secrets = {}, ...fields } = input;
    for (const [name, value] of Object.entries(secrets)) {
      if (value !== null && !fields.secretNames.includes(name)) throw new RpcError('BAD_REQUEST', `"${name}" is not marked as a secret`);
    }
    const cur = id !== undefined ? this.need(id) : undefined;
    const toSet = Object.entries(secrets).filter((e): e is [string, string] => e[1] !== null);
    // Encrypt before writing anything: a vault failure saves nothing.
    let ciphers: Buffer[] = [];
    if (toSet.length > 0) {
      try {
        ciphers = await this.d.vault.protect(toSet.map(([, v]) => v));
      } catch (e) {
        throw new RpcError('INTERNAL', `could not open the vault to save the secrets: ${errText(e)}`);
      }
    }
    const now = this.now();
    let saved: Connector;
    try {
      if (cur) {
        saved = this.d.repo.update(cur.id, fields, now) ?? this.need(cur.id);
        if (cur.command !== saved.command || JSON.stringify(cur.args) !== JSON.stringify(saved.args)) {
          saved = this.d.repo.clearToolsCache(cur.id, now) ?? saved;
        }
      } else saved = this.d.repo.insert(fields, now);
    } catch (e) {
      if (e instanceof ConnectorNameTakenError) throw new RpcError('BAD_REQUEST', e.message);
      throw e;
    }

    let secretsChanged = false;
    toSet.forEach(([name], i) => {
      this.d.repo.secrets.setCipher(saved.id, name, ciphers[i]!);
      secretsChanged = true;
    });
    for (const [name, value] of Object.entries(secrets)) {
      if (value === null && this.d.repo.secrets.deleteSecret(saved.id, name)) secretsChanged = true;
    }
    // A variable that is no longer a secret loses its cipher.
    for (const name of this.d.repo.secrets.listSecretNames(saved.id)) {
      if (!saved.secretNames.includes(name) && this.d.repo.secrets.deleteSecret(saved.id, name)) secretsChanged = true;
    }

    if (cur && (secretsChanged || runShape(cur) !== runShape(saved) || (cur.enabled && !saved.enabled))) {
      await this.d.hub.stopConnector(saved.id, 'edit');
    }
    this.d.log.info('connector saved', { name: saved.name, created: !cur });
    this.changed(saved.id);
    return this.view(saved);
  }

  async delete(id: string): Promise<void> {
    const c = this.need(id);
    await this.d.hub.stopConnector(id, 'manual');
    this.d.repo.delete(id);
    this.d.log.info('connector deleted', { name: c.name });
    this.changed(id);
  }

  setPolicy(id: string, tool: string, policy: ToolPolicyValue): ConnectorListItem {
    this.need(id);
    const c = this.d.repo.setToolPolicy(id, tool, { policy, explicit: true }, this.now()) ?? this.need(id);
    this.changed(id);
    return this.view(c);
  }

  async setProject(projectId: string, id: string, on: boolean): Promise<void> {
    if (!this.d.projects.get(projectId)) throw new RpcError('NOT_FOUND', 'project not found');
    this.need(id);
    this.d.repo.projects.setEnabled(projectId, id, on);
    if (!on) {
      const keys = this.d.hub.states().filter((s) => s.connectorId === id && s.projectId === projectId && s.state !== 'failed').map((s) => s.key);
      await Promise.all(keys.map((k) => this.d.hub.stop(k, 'manual')));
    }
    this.changed(id);
  }

  /** Starts the server apart from any project (`test:<id>`), reads its name and tools, and stops it. */
  async test(id: string, projectId?: string): Promise<ConnectorTestResult> {
    const c = this.need(id);
    const key = `test:${id}`;
    const cwd = (projectId !== undefined ? this.d.projects.get(projectId)?.path : undefined) ?? homedir();
    const started = this.now();
    try {
      const srv = await this.d.hub.ensure(c, { key, cwd });
      const info = srv.client?.getServerVersion();
      const tools = (this.d.repo.get(id)?.toolsCache ?? []).map((t) => t.name);
      const stderr = this.d.hub.stderrOf(key).trim();
      return {
        ok: true,
        ...(info?.name !== undefined && { serverName: info.name }),
        ...(info?.version !== undefined && { serverVersion: info.version }),
        tools,
        ms: this.now() - started,
        ...(stderr !== '' && { stderr: stderr.slice(-2000) }),
      };
    } catch (e) {
      return { ok: false, ms: this.now() - started, error: errText(e) };
    } finally {
      await this.d.hub.stop(key, 'manual');
      this.changed(id);
    }
  }

  async stop(id: string): Promise<void> {
    this.need(id);
    await this.d.hub.stopConnector(id, 'manual');
  }

  /** Registry search for the screen (K7). A registry failure comes back as `error`, not as an RPC failure. */
  async search(query: string, cursor?: string): Promise<RegistrySearchResult> {
    if (!this.d.registry) return { items: [], error: 'a busca no catálogo não está disponível' };
    try {
      const page = await this.d.registry.search(query, cursor);
      const catalog = this.d.repo.list();
      return { items: page.servers.map((s) => toHit(s, catalog)), ...(page.nextCursor !== undefined && { nextCursor: page.nextCursor }) };
    } catch (e) {
      this.d.log.warn('registry search failed', { err: errText(e) });
      return { items: [], error: `não consegui consultar o catálogo: ${errText(e)}` };
    }
  }

  /** Registry connectors whose pinned version differs from the registry's latest. Failures are skipped. */
  async checkUpdates(): Promise<ConnectorUpdate[]> {
    const registry = this.d.registry;
    if (!registry) return [];
    const pinned = this.d.repo.list().filter((c) => c.source === 'registry' && c.registryName !== undefined && c.version !== undefined);
    const results = await Promise.allSettled(
      pinned.map(async (c): Promise<ConnectorUpdate | undefined> => {
        const latest = await registry.latest(c.registryName!);
        if (!latest) return undefined;
        const draft = toConnectorInput(latest);
        const version = draft.ok ? (draft.input.version ?? latest.version) : latest.version;
        return version !== c.version ? { id: c.id, current: c.version!, latest: version } : undefined;
      }),
    );
    const out: ConnectorUpdate[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) out.push(r.value);
      else if (r.status === 'rejected') this.d.log.warn('registry update check failed', { err: errText(r.reason) });
    }
    return out;
  }

  /** Pins `version` in the command; secrets and tool rules stay, running servers stop (through `save`). */
  async applyUpdate(id: string, version: string): Promise<ConnectorListItem> {
    const c = this.need(id);
    if (c.version === undefined) throw new RpcError('BAD_REQUEST', 'connector has no pinned version');
    const args = bumpVersionArgs(c.args, c.version, version);
    if (!args) throw new RpcError('BAD_REQUEST', `não achei a versão ${c.version} no comando; edite o conector à mão`);
    const { id: _id, toolPolicies: _p, toolsCache: _t, createdAt: _c, updatedAt: _u, ...fields } = c;
    return this.save(id, { ...fields, args, version });
  }

  private scan(projectId?: string): { items: ScanItem[]; warnings: string[] } {
    const paths = this.d.configPaths ?? { claude: claudeConfigPath(), codex: codexConfigPath() };
    const read = this.d.readText ?? readIfExists;
    const warnings: string[] = [];
    const load = (path: string, label: string): string | undefined => {
      try {
        return read(path);
      } catch (e) {
        warnings.push(`não consegui ler ${label}: ${errText(e)}`);
        return undefined;
      }
    };
    const claudeJson = load(paths.claude, 'o arquivo do Claude Code');
    const codexToml = load(paths.codex, 'o config.toml do Codex');
    const projectDir = projectId !== undefined ? this.d.projects.get(projectId)?.path : undefined;
    const r = scanImports({
      ...(claudeJson !== undefined && { claudeJson }),
      ...(codexToml !== undefined && { codexToml }),
      ...(projectDir !== undefined && { projectDir }),
      catalog: this.d.repo.list(),
    });
    return { items: r.items, warnings: [...warnings, ...r.warnings] };
  }

  /** K9: servers configured in Claude Code and Codex, without secret values. Read only. */
  importScan(projectId?: string): ImportScanResult {
    const r = this.scan(projectId);
    return { items: r.items.map((i) => i.candidate), warnings: r.warnings };
  }

  /**
   * Imports the scanned servers named by `keys`. The files are read again here, so secret values go from the
   * CLI config straight to the vault and never through the screen. One failure does not stop the others.
   */
  async importApply(projectId: string | undefined, keys: string[]): Promise<ImportApplyResult> {
    const byKey = new Map(this.scan(projectId).items.map((i) => [i.candidate.key, i]));
    const result: ImportApplyResult = { added: [], errors: [] };
    for (const key of new Set(keys)) {
      const item = byKey.get(key);
      if (!item) {
        result.errors.push({ key, error: 'não está mais nos arquivos do Claude/Codex' });
        continue;
      }
      if (!item.input) {
        result.errors.push({ key, error: item.candidate.reason ?? 'não pode ser importado' });
        continue;
      }
      // Earlier items of this same call are in the catalog now: check again by command + args.
      const same = this.d.repo.list().find((c) => c.command.trim().toLowerCase() === item.input!.command.trim().toLowerCase() && JSON.stringify(c.args) === JSON.stringify(item.input!.args));
      if (same) {
        result.errors.push({ key, error: `já existe como "${same.name}"` });
        continue;
      }
      try {
        const saved = await this.save(undefined, item.input);
        result.added.push(saved.name);
      } catch (e) {
        result.errors.push({ key, error: errText(e) });
      }
    }
    this.d.log.info('connectors imported', { added: result.added.length, failed: result.errors.length });
    return result;
  }

  /** Whether the command exists: a path is checked as is, a bare name through `where`. */
  async checkRuntime(command: string): Promise<RuntimeCheck> {
    const cmd = command.trim();
    if (isAbsolute(cmd) || /[\\/]/.test(cmd)) {
      const found = (this.d.exists ?? existsSync)(cmd);
      return { found, ...(found && { path: cmd }) };
    }
    const path = await (this.d.where ?? whereFirst)(cmd);
    return { found: path !== undefined, ...(path !== undefined && { path }) };
  }
}

export function registerConnectorRpc(router: RpcRouter, admin: ConnectorAdmin): void {
  router.register('connectors.list', ({ projectId }) => admin.list(projectId));
  router.register('connectors.get', ({ id }) => admin.get(id));
  router.register('connectors.save', ({ id, input }) => admin.save(id, input));
  router.register('connectors.delete', async ({ id }) => {
    await admin.delete(id);
    return { ok: true as const };
  });
  router.register('connectors.setPolicy', ({ id, tool, policy }) => admin.setPolicy(id, tool, policy));
  router.register('connectors.setProject', async ({ projectId, id, on }) => {
    await admin.setProject(projectId, id, on);
    return { ok: true as const };
  });
  router.register('connectors.test', ({ id, projectId }) => admin.test(id, projectId));
  router.register('connectors.stop', async ({ id }) => {
    await admin.stop(id);
    return { ok: true as const };
  });
  router.register('connectors.parseJson', ({ text }) => parseMcpServersJson(text));
  router.register('connectors.checkRuntime', ({ command }) => admin.checkRuntime(command));
  router.register('connectors.search', ({ query, cursor }) => admin.search(query, cursor));
  router.register('connectors.checkUpdates', () => admin.checkUpdates());
  router.register('connectors.applyUpdate', ({ id, version }) => admin.applyUpdate(id, version));
  router.register('connectors.importScan', ({ projectId }) => admin.importScan(projectId));
  router.register('connectors.importApply', ({ projectId, keys }) => admin.importApply(projectId, keys));
}
