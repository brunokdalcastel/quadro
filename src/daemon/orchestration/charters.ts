import { charterHash, charterTexts, charterUpdateMessage, renderCharter, TeamCharterSchema, type TeamCharter, type TeamCharterInput } from '../../shared/teamCharter.js';
import type { AgentEvent, Pane } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';
import { teamOf } from './teamLimits.js';
import type { SecretGate } from '../rules/secretGate.js';

/** Team charter (0.10, G1): stored per lead, delivered once per version in front of the lead's next message. */

export const charterKey = (leadId: string): string => `team.charter.${leadId}`;
export const charterSentKey = (leadId: string): string => `team.charter.sent.${leadId}`;
const SEPARATOR = '\n\n---\n\n';
const BUSY = new Set(['starting', 'working', 'awaiting_approval']);

export class CharterError extends Error {}

/** The charter stored for a lead; an invalid one is ignored with a warning (RNF5). */
export function readCharter(store: Pick<Store, 'settings'>, leadId: string, log?: Logger): TeamCharter | undefined {
  const raw = store.settings.get<unknown>(charterKey(leadId));
  if (raw === undefined || raw === null) return undefined;
  const r = TeamCharterSchema.safeParse(raw);
  if (!r.success) {
    log?.warn('invalid team charter ignored', { leadId });
    return undefined;
  }
  return r.data;
}

/** Text the lead's CLI receives: the charter block in front when this version was not delivered yet. Pure. */
export function decorateWithCharter(charter: TeamCharter, text: string): string {
  return `${renderCharter(charter)}${SEPARATOR}${text}`;
}

export interface ChartersDeps {
  store: Store;
  router: Pick<RpcRouter, 'broadcast'>;
  agents: Pick<AgentManager, 'isRunning' | 'state' | 'send'>;
  log: Logger;
  /** Refuses a text that looks like a secret (G7); throws. */
  secrets?: Pick<SecretGate, 'check'>;
}

export class Charters {
  /** Leads whose charter changed while they were busy: the update goes out at the next idle. */
  private readonly pending = new Set<string>();

  constructor(private readonly d: ChartersDeps) {}

  private lead(paneId: string): Extract<Pane, { kind: 'agent' }> | undefined {
    const team = teamOf(this.d.store, paneId);
    return team && team.config.role === 'master' ? team : undefined;
  }

  /** The charter of the team `paneId` belongs to. */
  get(paneId: string): TeamCharter | undefined {
    const lead = this.lead(paneId);
    return lead ? readCharter(this.d.store, lead.id, this.d.log) : undefined;
  }

  /** The lead id of the team `paneId` belongs to (only leads have charters). */
  leadOf(paneId: string): string | undefined {
    return this.lead(paneId)?.id;
  }

  /** Saves (or removes, with null) the charter of the team of `paneId`. Validates and refuses secrets. */
  async set(paneId: string, input: TeamCharterInput | null): Promise<TeamCharter | undefined> {
    const lead = this.lead(paneId);
    if (!lead) throw new CharterError('o painel não pertence a um time com líder');
    if (input === null) {
      this.d.store.settings.delete(charterKey(lead.id));
      this.d.store.settings.delete(charterSentKey(lead.id));
      this.pending.delete(lead.id);
      this.changed(lead);
      return undefined;
    }
    const charter = TeamCharterSchema.parse(input);
    // Typed in the UI: the user fixes the text, there is nothing to release.
    this.d.secrets?.check(lead.id, charterTexts(charter), { releasable: false });
    this.d.store.settings.set(charterKey(lead.id), charter);
    this.changed(lead);
    await this.deliver(lead.id);
    return charter;
  }

  private changed(lead: Pane): void {
    tryRecordEvent(this.d.store, this.d.log, lead, 'charter.updated', {});
    this.d.router.broadcast('team.charter', { projectId: lead.projectId, teamId: lead.id });
  }

  /** Sends the update now when the lead is idle; busy → at the next idle; stopped → with its next message. */
  private async deliver(leadId: string): Promise<void> {
    if (!this.d.agents.isRunning(leadId)) return;
    if (BUSY.has(this.d.agents.state(leadId).status)) {
      this.pending.add(leadId);
      return;
    }
    const charter = readCharter(this.d.store, leadId, this.d.log);
    if (!charter) return;
    this.pending.delete(leadId);
    const pane = this.d.store.panes.get(leadId);
    this.d.store.settings.set(charterSentKey(leadId), `${charterHash(charter)}|${pane?.kind === 'agent' ? pane.config.agent : ''}`);
    try {
      await this.d.agents.send(leadId, charterUpdateMessage(charter));
    } catch (e) {
      this.d.log.warn('charter update not delivered', { leadId, err: e instanceof Error ? e.message : String(e) });
    }
  }

  /** `AgentManagerDeps.decorateSend`: puts the charter in front of a lead's message once per version. */
  decorate(paneId: string, text: string): string {
    const pane = this.d.store.panes.get(paneId);
    if (pane?.kind !== 'agent' || pane.config.role !== 'master') return text;
    const charter = readCharter(this.d.store, paneId, this.d.log);
    if (!charter) return text;
    // A different CLI starts a fresh session that never saw the charter: the mark carries the CLI.
    const hash = `${charterHash(charter)}|${pane.config.agent}`;
    if (this.d.store.settings.get<string>(charterSentKey(paneId)) === hash) return text;
    this.d.store.settings.set(charterSentKey(paneId), hash);
    this.pending.delete(paneId);
    return decorateWithCharter(charter, text);
  }

  /** Feed from `AgentManager.onEvent`: a pending update goes out when the lead becomes idle. */
  onAgentEvent(paneId: string, e: AgentEvent): void {
    if (e.type === 'status' && e.status === 'idle' && this.pending.has(paneId)) void this.deliver(paneId);
  }

  /** A cleared lead starts a new session that never saw the charter: its next message carries it again. */
  resetDelivery(paneId: string): void {
    this.pending.delete(paneId);
    this.d.store.settings.delete(charterSentKey(paneId));
  }

  /** A closed pane takes its charter with it. */
  forget(paneId: string): void {
    this.pending.delete(paneId);
    this.d.store.settings.delete(charterKey(paneId));
    this.d.store.settings.delete(charterSentKey(paneId));
  }
}
