import type { AgentManager } from '../agents/agentManager.js';
import type { Logger } from '../log.js';
import type { Store } from '../store/index.js';
import { teamOf } from '../orchestration/teamLimits.js';
import type { TurnFlags } from '../rules/flagTurn.js';
import type { AgentEvent, ReceiptSuspicious } from '../../shared/types.js';
import type { CommandLog } from './commandLog.js';

export interface ReceiptsDeps {
  store: Store;
  agents: Pick<AgentManager, 'inject'>;
  log: Logger;
  commands: Pick<CommandLog, 'teamWindow' | 'turnStart'>;
  flags: Pick<TurnFlags, 'since'>;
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

  /** Builds the receipt of the lead's turn `[from, to]`; returns whether one was written. */
  write(leadId: string, from: number, to: number): boolean {
    const lead = this.d.store.panes.get(leadId);
    if (!lead) return false;
    const { commands, more } = this.d.commands.teamWindow(leadId, from, to);
    const suspicious: ReceiptSuspicious[] = [];
    for (const p of this.d.store.panes.listByProject(lead.projectId)) {
      if (p.id !== leadId && teamOf(this.d.store, p.id)?.id !== leadId) continue;
      for (const f of this.d.flags.since(p.id, from)) {
        if (f.ts <= to) suspicious.push({ rule: f.rule, paths: f.paths, paneNumber: p.number });
      }
    }
    if (commands.length === 0 && more === 0 && suspicious.length === 0) return false;
    const failed = commands.filter((c) => !c.ok).length;
    this.d.agents.inject(leadId, { type: 'receipt', commands, failed, more, ...(suspicious.length > 0 && { suspicious }) });
    return true;
  }
}
