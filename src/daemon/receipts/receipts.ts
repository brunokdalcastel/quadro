import type { AgentManager } from '../agents/agentManager.js';
import type { Logger } from '../log.js';
import type { Store } from '../store/index.js';
import { teamOf } from '../orchestration/teamLimits.js';
import type { TurnFlags } from '../rules/flagTurn.js';
import type { AgentEvent, ReceiptCommand, ReceiptSuspicious } from '../../shared/types.js';
import type { CommandLog } from './commandLog.js';
import type { TeamCharter } from '../../shared/teamCharter.js';
import type { ReceiptCriterion } from '../../shared/types.js';
import { criteriaState } from './criteria.js';
import type { TeamDone } from './teamDone.js';

export interface ReceiptsDeps {
  store: Store;
  agents: Pick<AgentManager, 'inject'>;
  log: Logger;
  commands: Pick<CommandLog, 'teamWindow' | 'turnStart'>;
  flags: Pick<TurnFlags, 'since'>;
  /** Done criteria of the lead's charter and the checks already marked (0.10, G4). */
  charterOf?: (leadId: string) => TeamCharter | undefined;
  done?: Pick<TeamDone, 'checked' | 'saveReceipt'>;
  now?: () => number;
}

/**
 * Command receipt (M4): when a lead's turn ends, writes one `receipt` item below its answer with the commands the
 * lead and its workers ran meanwhile and, when a worker edited a protected path, the "suspicious green" mark.
 * A turn with no command and no flag leaves no receipt.
 */
export class Receipts {
  constructor(private readonly d: ReceiptsDeps) {}

  /** Feed with every agent event; on a lead's `turn.end` the receipt follows in the next tick. */
  ingest(paneId: string, e: AgentEvent): void {
    if (e.type !== 'turn.end') return;
    const pane = this.d.store.panes.get(paneId);
    if (!pane || pane.kind !== 'agent' || pane.config.role !== 'master') return;
    const from = this.d.commands.turnStart(paneId);
    const to = (this.d.now ?? Date.now)();
    if (from === undefined) return;
    setImmediate(() => {
      try {
        this.write(paneId, from, to);
      } catch (err) {
        this.d.log.warn('receipt failed', { paneId, err: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  /** Commands and protected-path flags of the lead's team in `[from, to]`. */
  private window(leadId: string, from: number, to: number) {
    const lead = this.d.store.panes.get(leadId);
    if (!lead) return undefined;
    const { commands, more } = this.d.commands.teamWindow(leadId, from, to);
    const suspicious: ReceiptSuspicious[] = [];
    for (const p of this.d.store.panes.listByProject(lead.projectId)) {
      if (p.id !== leadId && teamOf(this.d.store, p.id)?.id !== leadId) continue;
      for (const f of this.d.flags.since(p.id, from)) {
        if (f.ts <= to) suspicious.push({ rule: f.rule, paths: f.paths, paneNumber: p.number });
      }
    }
    return { commands, more, suspicious };
  }

  private criteria(leadId: string, w: { commands: ReceiptCommand[]; suspicious: ReceiptSuspicious[] }): ReceiptCriterion[] {
    const done = this.d.charterOf?.(leadId)?.done ?? [];
    if (done.length === 0) return [];
    return criteriaState(done, w.commands, w.suspicious.length > 0, this.d.done?.checked(leadId) ?? new Set());
  }

  /** Builds the receipt of the lead's turn `[from, to]`; returns whether one was written. */
  write(leadId: string, from: number, to: number): boolean {
    const w = this.window(leadId, from, to);
    if (!w) return false;
    const { commands, more, suspicious } = w;
    const criteria = this.criteria(leadId, w);
    if (commands.length === 0 && more === 0 && suspicious.length === 0 && criteria.length === 0) return false;
    const failed = commands.filter((c) => !c.ok).length;
    if (criteria.length > 0) this.d.done?.saveReceipt(leadId, criteria);
    this.d.agents.inject(leadId, { type: 'receipt', commands, failed, more, ...(suspicious.length > 0 && { suspicious }), ...(criteria.length > 0 && { criteria }) });
    return true;
  }

  /** The criteria as they stand in the lead's current turn (tool `check_done`); undefined without criteria. */
  criteriaNow(leadId: string): ReceiptCriterion[] | undefined {
    const from = this.d.commands.turnStart(leadId);
    const w = this.window(leadId, from ?? 0, (this.d.now ?? Date.now)());
    if (!w) return undefined;
    const c = this.criteria(leadId, w);
    return c.length > 0 ? c : undefined;
  }
}
