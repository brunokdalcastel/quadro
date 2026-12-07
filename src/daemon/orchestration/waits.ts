export type WaitOutcome = 'done' | 'timeout' | 'closed';

interface PaneWait {
  /** A message was sent and its turn has not ended yet. */
  pending: boolean;
  /** A turn ended and nobody has read its result. */
  unread: boolean;
}

type Waiter = (o: 'done' | 'closed') => void;

/** Tracks worker turns so the master can block on "the next worker that finishes". */
export class WaitRegistry {
  private readonly state = new Map<string, PaneWait>();
  private readonly waiters = new Map<string, Set<Waiter>>();

  /** `isBusy` reports work the registry did not see start (e.g. the user typed into the worker). */
  constructor(private readonly isBusy: (paneId: string) => boolean = () => false) {}

  private get(paneId: string): PaneWait {
    let s = this.state.get(paneId);
    if (!s) {
      s = { pending: false, unread: false };
      this.state.set(paneId, s);
    }
    return s;
  }

  /** A message was just sent to the pane: its result is now awaited and the old one is stale. */
  markSent(paneId: string): void {
    const s = this.get(paneId);
    s.pending = true;
    s.unread = false;
  }

  markTurnEnd(paneId: string): void {
    const s = this.get(paneId);
    s.pending = false;
    s.unread = true;
    this.flush(paneId, 'done');
  }

  /** The pane was closed (or its agent exited): waiters are released. */
  markClosed(paneId: string): void {
    this.state.delete(paneId);
    this.flush(paneId, 'closed');
  }

  /** The result was handed to the master. */
  consume(paneId: string): void {
    const s = this.state.get(paneId);
    if (s) s.unread = false;
  }

  hasUnread(paneId: string): boolean {
    return this.state.get(paneId)?.unread ?? false;
  }

  /** Done now: an unread result exists, or nothing is in flight. */
  private ready(paneId: string): 'unread' | 'idle' | undefined {
    if (this.hasUnread(paneId)) return 'unread';
    const s = this.state.get(paneId);
    if (!(s?.pending ?? false) && !this.isBusy(paneId)) return 'idle';
    return undefined;
  }

  waitForTurnEnd(paneId: string, timeoutMs: number): Promise<WaitOutcome> {
    return this.waitForAny([paneId], timeoutMs).then((r) => r.outcome);
  }

  /** Resolves with the first pane that is done; unread results win over merely idle panes. */
  waitForAny(paneIds: string[], timeoutMs: number): Promise<{ paneId?: string; outcome: WaitOutcome }> {
    const unread = paneIds.find((id) => this.ready(id) === 'unread');
    if (unread !== undefined) return Promise.resolve({ paneId: unread, outcome: 'done' });
    const idle = paneIds.find((id) => this.ready(id) === 'idle');
    if (idle !== undefined) return Promise.resolve({ paneId: idle, outcome: 'done' });
    if (timeoutMs <= 0) return Promise.resolve({ outcome: 'timeout' });

    return new Promise((resolve) => {
      const registered: [string, Waiter][] = [];
      let timer: NodeJS.Timeout | undefined;
      const finish = (r: { paneId?: string; outcome: WaitOutcome }): void => {
        if (timer) clearTimeout(timer);
        for (const [id, w] of registered) this.waiters.get(id)?.delete(w);
        resolve(r);
      };
      for (const id of paneIds) {
        const w: Waiter = (o) => finish({ paneId: id, outcome: o });
        registered.push([id, w]);
        let set = this.waiters.get(id);
        if (!set) {
          set = new Set();
          this.waiters.set(id, set);
        }
        set.add(w);
      }
      timer = setTimeout(() => finish({ outcome: 'timeout' }), timeoutMs);
    });
  }

  private flush(paneId: string, o: 'done' | 'closed'): void {
    const set = this.waiters.get(paneId);
    if (!set) return;
    for (const w of [...set]) w(o);
  }
}
