import type { SettingsRepo } from '../store/repos/settingsRepo.js';

export interface ClosedSession {
  sessionId: string;
  agent: 'claude' | 'codex' | 'antigravity';
  model?: string;
  title: string;
  closedAt: number;
  /** Coordinator conversations: the leads it followed. */
  follow?: { all: boolean; paneIds: string[] };
}

export const MAX_SESSIONS_PER_PROJECT = 20;

/**
 * `agent`: sessions of closed canvas agents ("resume session"). `coordinator`: earlier conversations of the
 * project coordinator. Separate lists, so neither pushes the other's entries out of the cap.
 */
export type SessionScope = 'agent' | 'coordinator';

const key = (projectId: string, scope: SessionScope): string => `${scope}.sessions.${projectId}`;

/** Newest first. */
export function listClosedSessions(settings: Pick<SettingsRepo, 'get'>, projectId: string, scope: SessionScope = 'agent'): ClosedSession[] {
  return settings.get<ClosedSession[]>(key(projectId, scope)) ?? [];
}

/** Remembers a session (deduped by sessionId, capped per project). Returns the list as stored. */
export function recordClosedSession(
  settings: Pick<SettingsRepo, 'get' | 'set'>,
  projectId: string,
  entry: ClosedSession,
  scope: SessionScope = 'agent',
): ClosedSession[] {
  const rest = listClosedSessions(settings, projectId, scope).filter((s) => s.sessionId !== entry.sessionId);
  const list = [entry, ...rest].slice(0, MAX_SESSIONS_PER_PROJECT);
  settings.set(key(projectId, scope), list);
  return list;
}

/** Drops one session from the list (e.g. it was reopened). Returns the list as stored. */
export function forgetClosedSession(
  settings: Pick<SettingsRepo, 'get' | 'set'>,
  projectId: string,
  sessionId: string,
  scope: SessionScope = 'agent',
): ClosedSession[] {
  const list = listClosedSessions(settings, projectId, scope).filter((s) => s.sessionId !== sessionId);
  settings.set(key(projectId, scope), list);
  return list;
}
