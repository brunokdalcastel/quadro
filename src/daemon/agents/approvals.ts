import { randomUUID } from 'node:crypto';
import type { ApprovalAction, Decision } from '../../shared/types.js';

export interface PendingApproval {
  approvalId: string;
  paneId: string;
  title: string;
  detail: string;
  /** Extra answers offered besides allow/deny. */
  actions?: ApprovalAction[];
}

interface Entry extends PendingApproval {
  resolve: (d: Decision) => void;
}

/** Per-pane queue of approvals waiting for a user decision. */
export class Approvals {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly onResolved: (a: PendingApproval, d: Decision) => void = () => {}) {}

  /** Registers a request; `onCreated` fires before the promise can settle. */
  request(
    paneId: string,
    info: { title: string; detail: string; actions?: readonly ApprovalAction[] | undefined },
    onCreated: (a: PendingApproval) => void = () => {},
  ): { approvalId: string; decision: Promise<Decision> } {
    const approvalId = `apr_${randomUUID()}`;
    let resolve!: (d: Decision) => void;
    const decision = new Promise<Decision>((r) => (resolve = r));
    const entry: Entry = { approvalId, paneId, title: info.title, detail: info.detail, ...(info.actions && info.actions.length > 0 && { actions: [...info.actions] }), resolve };
    this.entries.set(approvalId, entry);
    onCreated(entry);
    return { approvalId, decision };
  }

  /** Returns false when the id is unknown (already resolved or never existed). */
  resolve(approvalId: string, decision: Decision): boolean {
    const e = this.entries.get(approvalId);
    if (!e) return false;
    this.entries.delete(approvalId);
    e.resolve(decision);
    this.onResolved(e, decision);
    return true;
  }

  has(approvalId: string): boolean {
    return this.entries.has(approvalId);
  }

  pending(paneId: string): PendingApproval[] {
    return [...this.entries.values()].filter((e) => e.paneId === paneId).map(({ resolve: _r, ...rest }) => rest);
  }

  /** Denies everything pending for a pane (pane closed or agent stopped). */
  denyPane(paneId: string): number {
    const ids = this.pending(paneId).map((p) => p.approvalId);
    for (const id of ids) this.resolve(id, 'deny');
    return ids.length;
  }
}
