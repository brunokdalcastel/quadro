// Tracks which agents are busy, from daemon frames observed in the main process (pure, testable).

const BUSY = new Set(['working', 'awaiting_approval']);

export class AgentActivity {
  private readonly status = new Map<string, string>();

  /** Agents that would be interrupted by an install. */
  busyCount(): number {
    let n = 0;
    for (const s of this.status.values()) if (BUSY.has(s)) n++;
    return n;
  }

  replaceAll(entries: Iterable<readonly [string, string]>): void {
    this.status.clear();
    for (const [id, s] of entries) this.status.set(id, s);
  }

  /** Applies a daemon text frame; true when a status changed. */
  applyFrame(text: string): boolean {
    if (!text.startsWith('{"t":"evt"')) return false;
    const isStatus = text.includes('"topic":"agent.event"') && text.includes('"type":"status"');
    const isDelete = text.includes('"topic":"pane.deleted"');
    if (!isStatus && !isDelete) return false;
    let f: { topic?: unknown; data?: { paneId?: unknown; id?: unknown; event?: { type?: unknown; status?: unknown } } };
    try {
      f = JSON.parse(text) as typeof f;
    } catch {
      return false;
    }
    if (f.topic === 'pane.deleted') {
      const id = f.data?.id;
      return typeof id === 'string' && this.status.delete(id);
    }
    if (f.topic !== 'agent.event' || f.data?.event?.type !== 'status') return false;
    const { paneId } = f.data;
    const s = f.data.event.status;
    if (typeof paneId !== 'string' || typeof s !== 'string' || this.status.get(paneId) === s) return false;
    this.status.set(paneId, s);
    return true;
  }
}
