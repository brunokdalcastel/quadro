import type { LeadEvent } from '../../../shared/types.js';

export { leadSummary } from '../../../shared/leadStatusText.js';

/** Distinct panes of the events, in order of first appearance (for the chips). */
export function leadPanes(events: LeadEvent[]): { paneId: string; number: number; agent: LeadEvent['agent']; title: string }[] {
  const seen = new Map<string, { paneId: string; number: number; agent: LeadEvent['agent']; title: string }>();
  for (const e of events) if (!seen.has(e.paneId)) seen.set(e.paneId, { paneId: e.paneId, number: e.number, agent: e.agent, title: e.title });
  return [...seen.values()];
}
