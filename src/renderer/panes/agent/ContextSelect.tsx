import { useState } from 'react';
import { effectiveContext, type ContextProfile, type Pane } from '../../../shared/types.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';
import { CONTEXT_LABEL, contextTitle } from './contextLabels.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;

/** Lean/full context of an agent pane; changing it restarts the agent (agent.setContext). Locked while it works. */
export function ContextSelect({ pane, busy }: { pane: AgentData; busy: boolean }) {
  const setError = useStore((s) => s.setError);
  const [saving, setSaving] = useState(false);
  const current = effectiveContext(pane.config);
  const locked = busy || saving;
  return (
    <select
      className="ag-foot-select"
      data-testid="context-select"
      value={current}
      disabled={locked}
      title={contextTitle(pane.config.agent, locked)}
      onChange={(e) => {
        setSaving(true);
        void daemon
          .call('agent.setContext', { paneId: pane.id, context: e.target.value as ContextProfile })
          .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
          .finally(() => setSaving(false));
      }}
    >
      {(Object.keys(CONTEXT_LABEL) as ContextProfile[]).map((c) => (
        <option key={c} value={c}>
          {CONTEXT_LABEL[c]}
        </option>
      ))}
    </select>
  );
}
