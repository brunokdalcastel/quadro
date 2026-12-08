import type { AgentEvent, AgentId, SlashCommand } from '../../shared/types.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';

/** Upper bound kept per list (a CLI with many plugins reports a few hundred). */
export const MAX_COMMANDS = 1000;

const settingsKey = (agent: AgentId): string => `agent.commands.${agent}`;

/**
 * `next` wins; descriptions and hints it lacks come from `prev` (Claude's `init` has names only,
 * `commands_changed` brings the descriptions).
 */
export function mergeCommands(prev: readonly SlashCommand[] | undefined, next: readonly SlashCommand[]): SlashCommand[] {
  const old = new Map((prev ?? []).map((c) => [c.name, c]));
  return next.slice(0, MAX_COMMANDS).map((c) => {
    const o = old.get(c.name);
    if (!o) return c;
    const description = c.description ?? o.description;
    const argumentHint = c.argumentHint ?? o.argumentHint;
    return { name: c.name, ...(description !== undefined && { description }), ...(argumentHint !== undefined && { argumentHint }) };
  });
}

function isCommandList(v: unknown): v is SlashCommand[] {
  return Array.isArray(v) && v.every((c) => typeof c === 'object' && c !== null && typeof (c as { name?: unknown }).name === 'string');
}

export interface SlashCommandDeps {
  store: Store;
  router: RpcRouter;
  log: Logger;
}

/**
 * Slash commands per pane, as its CLI reported them. A CLI only reports them once a session starts
 * (Claude: after the first message), so the last list per CLI is remembered and offered to new panes.
 */
export class SlashCommandService {
  private readonly byPane = new Map<string, SlashCommand[]>();

  constructor(private readonly d: SlashCommandDeps) {}

  /** Feeds every agent event; keeps only `commands` ones. */
  ingest(paneId: string, e: AgentEvent): void {
    if (e.type !== 'commands') return;
    const pane = this.d.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent') return;
    const agent = pane.config.agent;
    const commands = mergeCommands(this.byPane.get(paneId) ?? this.cached(agent), e.commands);
    this.byPane.set(paneId, commands);
    try {
      this.d.store.settings.set(settingsKey(agent), commands);
    } catch (err) {
      this.d.log.warn('slash commands persist failed', { err: err instanceof Error ? err.message : String(err) });
    }
    this.d.router.broadcast('agent.commands', { paneId, agent });
  }

  forPane(paneId: string): SlashCommand[] {
    const own = this.byPane.get(paneId);
    if (own) return own;
    const pane = this.d.store.panes.get(paneId);
    return pane && pane.kind === 'agent' ? this.cached(pane.config.agent) : [];
  }

  forget(paneId: string): void {
    this.byPane.delete(paneId);
  }

  private cached(agent: AgentId): SlashCommand[] {
    const v = this.d.store.settings.get<unknown>(settingsKey(agent));
    return isCommandList(v) ? v : [];
  }
}
