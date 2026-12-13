import type { EffectiveRules } from '../../shared/rules.js';
import { pillarStatus, type PillarItem } from '../../shared/pillars.js';
import type { Pane } from '../../shared/types.js';
import type { Store } from '../store/index.js';
import { readCharter } from './charters.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

/** The 8 pillars of a lead's team as it is now: its charter, the rules in force and its workers (0.10, G2). */
export function teamPillars(store: Pick<Store, 'panes' | 'settings'>, lead: AgentPane, rules: EffectiveRules): PillarItem[] {
  const workers = store.panes
    .listByProject(lead.projectId)
    .filter((p): p is AgentPane => p.kind === 'agent' && p.ownerPaneId === lead.id && p.config.role === 'worker');
  const implementers = workers.filter((w) => (w.config.workerRole ?? 'implementer') === 'implementer');
  return pillarStatus(readCharter(store, lead.id), {
    rules: { retryCap: rules.retryCap, protectedGroups: rules.protected.length, testCommands: rules.testCommands },
    team: {
      implementers: implementers.length,
      isolatedImplementers: implementers.filter((w) => w.config.worktree !== undefined).length,
      reviewers: workers.filter((w) => w.config.workerRole === 'reviewer').length,
    },
  });
}
