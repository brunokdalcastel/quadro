import type { Pane } from '../../shared/types.js';

/**
 * Tracks which panes were left over from a previous daemon life.
 *
 * Nothing is resumed automatically (that would spend quota without being asked):
 * - agent panes simply have no running process, so their state is `exited` and the UI offers "Retomar"
 *   (`agent.start` with the stored `sessionId`);
 * - terminal panes must not be auto-started by `term.attach`, so this tracker flags them as stale until
 *   the user restarts them.
 */
export class ResumeTracker {
  private readonly revived = new Set<string>();

  constructor(private readonly startedAt: number) {}

  /** True for a terminal pane created before this daemon booted that nobody restarted yet. */
  isStaleTerminal(pane: Pane, hasSession: boolean): boolean {
    return pane.kind === 'terminal' && !hasSession && pane.createdAt < this.startedAt && !this.revived.has(pane.id);
  }

  markRevived(paneId: string): void {
    this.revived.add(paneId);
  }
}
