import type { TeamCharter } from '../../shared/teamCharter.js';
import type { ReceiptCriterion } from '../../shared/types.js';
import { criteriaDone, criteriaLine } from '../../shared/criteria.js';
import type { Logger } from '../log.js';
import type { RpcRouter } from '../server/rpc.js';
import type { Store } from '../store/index.js';
import { tryRecordEvent } from '../store/projectEvents.js';

export const checksKey = (leadId: string): string => `team.checks.${leadId}`;
export const doneKey = (leadId: string): string => `team.done.${leadId}`;

export interface TeamDoneInfo {
  items: ReceiptCriterion[];
  line: string;
  /** All command criteria proved in the last receipt and all checks marked. */
  ready: boolean;
}

/**
 * Where the team stands on its done criteria (0.10, G4): the command states of the last receipt and the checks the
 * user marked. Only the rule decides "done"; the lead's text does not change it.
 */
export interface CriteriaTally {
  proved: number;
  failed: number;
  notRun: number;
}
const tallyKey = (leadId: string): string => `team.criteriaTally.${leadId}`;

export class TeamDone {
  constructor(private readonly d: { store: Pick<Store, 'panes' | 'events' | 'settings'>; router: Pick<RpcRouter, 'broadcast'>; log?: Pick<Logger, 'warn'> }) {}

  checked(leadId: string): Set<string> {
    const raw = this.d.store.settings.get<{ checked?: unknown }>(checksKey(leadId));
    const list = Array.isArray(raw?.checked) ? raw.checked.filter((x): x is string => typeof x === 'string') : [];
    return new Set(list);
  }

  /** Marks or unmarks a check criterion; records `criterion.checked`. */
  setChecked(leadId: string, text: string, checked: boolean): void {
    const set = this.checked(leadId);
    if (checked) set.add(text);
    else set.delete(text);
    this.d.store.settings.set(checksKey(leadId), { checked: [...set] });
    const lead = this.d.store.panes.get(leadId);
    if (lead) {
      tryRecordEvent(this.d.store, this.d.log, lead, 'criterion.checked', { text, checked });
      this.d.router.broadcast('team.done', { projectId: lead.projectId, teamId: leadId });
    }
  }

  /** Keeps the criteria of the receipt just written. */
  saveReceipt(leadId: string, items: ReceiptCriterion[]): void {
    this.d.store.settings.set(doneKey(leadId), items);
    // Running tally of command criteria for the periodic review (0.10, G8); reset when the team is reviewed.
    const t = this.tally(leadId);
    for (const i of items) {
      if (i.kind !== 'command') continue;
      if (i.state === 'provado') t.proved++;
      else if (i.state === 'não rodou') t.notRun++;
      else t.failed++;
    }
    this.d.store.settings.set(tallyKey(leadId), t);
    const lead = this.d.store.panes.get(leadId);
    if (lead) this.d.router.broadcast('team.done', { projectId: lead.projectId, teamId: leadId });
  }

  /** Command criteria proved, failed (or suspicious) and not run since the last review. */
  tally(leadId: string): CriteriaTally {
    return { proved: 0, failed: 0, notRun: 0, ...(this.d.store.settings.get<CriteriaTally>(tallyKey(leadId)) ?? {}) };
  }

  resetTally(leadId: string): void {
    this.d.store.settings.delete(tallyKey(leadId));
  }

  /** Current state against the charter: command criteria from the last receipt, checks as marked now. */
  info(leadId: string, charter: TeamCharter | undefined): TeamDoneInfo | undefined {
    if (!charter || charter.done.length === 0) return undefined;
    const last = this.d.store.settings.get<ReceiptCriterion[]>(doneKey(leadId)) ?? [];
    const checked = this.checked(leadId);
    const items: ReceiptCriterion[] = charter.done.map((c) => {
      if (c.kind === 'check') return { kind: 'check', text: c.text, state: checked.has(c.text) ? 'conferido' : 'conferir' };
      return last.find((l) => l.kind === 'command' && l.text === c.command) ?? { kind: 'command', text: c.command, state: 'não rodou' };
    });
    return { items, line: criteriaLine(items), ready: criteriaDone(items) };
  }

  forget(leadId: string): void {
    this.d.store.settings.delete(checksKey(leadId));
    this.d.store.settings.delete(doneKey(leadId));
    this.d.store.settings.delete(tallyKey(leadId));
  }
}
