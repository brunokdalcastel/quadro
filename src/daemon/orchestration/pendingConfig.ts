import type { AgentId } from '../../shared/types.js';
import type { SettingsRepo } from '../store/repos/settingsRepo.js';

/**
 * CLI/model/permission-mode changes the coordinator asked for busy team leads (A5/RF6). Persisted in settings
 * `coordinator.pendingConfig.<projectId>` (same pattern as leadQueue.ts) so they survive a daemon restart;
 * applied when the lead is idle again.
 */
export interface PendingConfig {
  agent?: AgentId;
  model?: string;
  permissionMode?: string;
}

type Settings = Pick<SettingsRepo, 'get' | 'set' | 'delete'>;
const key = (projectId: string): string => `coordinator.pendingConfig.${projectId}`;
const AGENTS = new Set<string>(['claude', 'codex', 'antigravity']);

function parseOne(raw: unknown): PendingConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: PendingConfig = {};
  if (typeof r.agent === 'string' && AGENTS.has(r.agent)) out.agent = r.agent as AgentId;
  if (typeof r.model === 'string') out.model = r.model;
  if (typeof r.permissionMode === 'string') out.permissionMode = r.permissionMode;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function readPendingConfigs(settings: Settings, projectId: string): Record<string, PendingConfig> {
  const raw = settings.get<unknown>(key(projectId));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, PendingConfig> = {};
  for (const [paneId, v] of Object.entries(raw as Record<string, unknown>)) {
    const cfg = parseOne(v);
    if (cfg) out[paneId] = cfg;
  }
  return out;
}

function write(settings: Settings, projectId: string, all: Record<string, PendingConfig>): void {
  if (Object.keys(all).length === 0) settings.delete(key(projectId));
  else settings.set(key(projectId), all);
}

export function readPendingConfig(settings: Settings, projectId: string, paneId: string): PendingConfig | undefined {
  return readPendingConfigs(settings, projectId)[paneId];
}

/** Merges `cfg` over what is already pending for the lead (later fields win). */
export function setPendingConfig(settings: Settings, projectId: string, paneId: string, cfg: PendingConfig): PendingConfig {
  const all = readPendingConfigs(settings, projectId);
  const merged = { ...all[paneId], ...cfg };
  all[paneId] = merged;
  write(settings, projectId, all);
  return merged;
}

/** Removes and returns the pending config of a lead. */
export function takePendingConfig(settings: Settings, projectId: string, paneId: string): PendingConfig | undefined {
  const all = readPendingConfigs(settings, projectId);
  const cfg = all[paneId];
  if (!cfg) return undefined;
  delete all[paneId];
  write(settings, projectId, all);
  return cfg;
}

export function dropPendingConfig(settings: Settings, projectId: string, paneId: string): void {
  takePendingConfig(settings, projectId, paneId);
}
