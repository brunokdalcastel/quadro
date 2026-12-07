import type { AgentConfig, AgentId, Pane } from '../../shared/types.js';
import { AgentConfigSchema } from '../../shared/types.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import {
  forgetClosedSession,
  listClosedSessions,
  recordClosedSession,
  type ClosedSession,
} from '../agents/sessionHistory.js';
import { readFollow, writeFollow, writeSuggestions } from './coordinatorTools.js';

/** The project coordinator: one hidden agent pane per project that talks to the user from the right-hand bar. */
export type CoordinatorPane = Extract<Pane, { kind: 'agent' }> & { config: AgentConfig & { role: 'coordinator' } };

export const COORDINATOR_TITLE = 'Coordenador';
export const DEFAULTS_KEY = 'coordinator.defaults';
const TITLE_MAX = 120;
/** Hidden panes never render, but a rect is part of every pane. */
const HIDDEN_RECT = { x: 0, y: 0, w: 1, h: 1 };

export interface CoordinatorDefaults {
  agent: AgentId;
  model?: string;
  permissionMode: string;
}
const FALLBACK: CoordinatorDefaults = { agent: 'claude', permissionMode: 'auto' };

export interface CoordinatorDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  agents: { stop(paneId: string): Promise<void> };
}

export class CoordinatorError extends Error {
  constructor(
    readonly code: 'BAD_REQUEST' | 'NOT_FOUND',
    message: string,
  ) {
    super(message);
  }
}

export function isCoordinator(p: Pane): p is CoordinatorPane {
  return p.kind === 'agent' && p.config.role === 'coordinator';
}

export function findCoordinator(store: Store, projectId: string): CoordinatorPane | undefined {
  return store.panes.listByProject(projectId).find(isCoordinator);
}

/** Settings `coordinator.defaults`, falling back to Claude + default model + `auto` when missing or invalid. */
export function coordinatorDefaults(store: Store): CoordinatorDefaults {
  const raw = store.settings.get<unknown>(DEFAULTS_KEY);
  const parsed = AgentConfigSchema.pick({ agent: true, model: true, permissionMode: true }).safeParse(raw);
  if (!parsed.success) return FALLBACK;
  const { agent, model, permissionMode } = parsed.data;
  return { agent, permissionMode, ...(model !== undefined && { model }) };
}

/** Returns the project's coordinator, creating it (stopped, no turn) the first time. Idempotent. */
export function ensureCoordinator(deps: CoordinatorDeps, projectId: string): CoordinatorPane {
  const { store, router } = deps;
  if (!store.projects.get(projectId)) throw new CoordinatorError('NOT_FOUND', 'project not found');
  const existing = findCoordinator(store, projectId);
  if (existing) return existing;
  const d = coordinatorDefaults(store);
  const pane = store.panes.create(
    {
      projectId,
      kind: 'agent',
      title: COORDINATOR_TITLE,
      rect: HIDDEN_RECT,
      config: { agent: d.agent, role: 'coordinator', permissionMode: d.permissionMode, ...(d.model !== undefined && { model: d.model }) },
    },
    Date.now(),
    { hidden: true },
  ) as CoordinatorPane;
  router.broadcast('pane.created', pane);
  return pane;
}

function need(deps: CoordinatorDeps, projectId: string): CoordinatorPane {
  const pane = findCoordinator(deps.store, projectId);
  if (!pane) throw new CoordinatorError('NOT_FOUND', 'project has no coordinator');
  return pane;
}

/** First user message of the visible conversation, one line, for the history list. */
function conversationTitle(store: Store, paneId: string): string {
  const first = store.transcript.list(paneId, 0, 50).find((i) => i.kind === 'user');
  const text = first?.text.replace(/\s+/g, ' ').trim();
  if (!text) return 'Conversa sem mensagens';
  return text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 1)}…` : text;
}

/** Saves the visible conversation (if it has a session) to the history and clears it from the pane. */
function archiveCurrent(deps: CoordinatorDeps, pane: CoordinatorPane, now: number): void {
  const { store } = deps;
  const sessionId = pane.config.sessionId;
  const follow = readFollow(store, pane.projectId);
  // Follows and suggestions belong to the conversation: the next one starts without them.
  writeFollow(store, pane.projectId, { all: false, paneIds: [] });
  writeSuggestions(store, deps.router, pane.projectId, []);
  if (sessionId === undefined) {
    store.transcript.clear(pane.id); // no session: nothing to resume later
    return;
  }
  const kept = recordClosedSession(
    store.settings,
    pane.projectId,
    {
      sessionId,
      agent: pane.config.agent,
      ...(pane.config.model !== undefined && { model: pane.config.model }),
      title: conversationTitle(store, pane.id),
      closedAt: now,
      ...((follow.all || follow.paneIds.length > 0) && { follow }),
    },
    'coordinator',
  );
  store.transcript.archive(pane.id, sessionId);
  store.transcript.pruneArchive(pane.id, new Set(kept.map((s) => s.sessionId)));
}

function setConfig(deps: CoordinatorDeps, pane: CoordinatorPane, config: AgentConfig): CoordinatorPane {
  const updated = deps.store.panes.update(pane.id, { config });
  if (!updated) throw new CoordinatorError('NOT_FOUND', 'coordinator not found');
  deps.router.broadcast('pane.updated', updated);
  return updated as CoordinatorPane;
}

/** Stops the coordinator, files the current conversation in the history and leaves an empty one. */
export async function newConversation(deps: CoordinatorDeps, projectId: string, now = Date.now()): Promise<CoordinatorPane> {
  const pane = need(deps, projectId);
  await deps.agents.stop(pane.id);
  const fresh = need(deps, projectId); // the stop may have saved a session id
  archiveCurrent(deps, fresh, now);
  const { sessionId: _old, ...rest } = fresh.config;
  return setConfig(deps, fresh, rest);
}

/** Earlier conversations of the project's coordinator, newest first. */
export function coordinatorHistory(store: Store, projectId: string): ClosedSession[] {
  return listClosedSessions(store.settings, projectId, 'coordinator');
}

/** Files the current conversation and reopens `sessionId` (its CLI/model and visible transcript). Stopped. */
export async function resumeConversation(deps: CoordinatorDeps, projectId: string, sessionId: string, now = Date.now()): Promise<CoordinatorPane> {
  const { store } = deps;
  const entry = coordinatorHistory(store, projectId).find((s) => s.sessionId === sessionId);
  if (!entry) throw new CoordinatorError('NOT_FOUND', 'conversation not found');
  const pane = need(deps, projectId);
  await deps.agents.stop(pane.id);
  const fresh = need(deps, projectId);
  if (fresh.config.sessionId === sessionId) return fresh;
  archiveCurrent(deps, fresh, now);
  forgetClosedSession(store.settings, projectId, sessionId, 'coordinator');
  store.transcript.restore(fresh.id, sessionId);
  if (entry.follow) writeFollow(store, projectId, entry.follow);
  const { model: _m, ...rest } = fresh.config;
  return setConfig(deps, fresh, {
    ...rest,
    agent: entry.agent,
    ...(entry.model !== undefined && { model: entry.model }),
    sessionId,
  });
}
