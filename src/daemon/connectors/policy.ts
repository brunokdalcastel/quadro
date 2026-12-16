import type { ToolPolicy } from '../../shared/connectors.js';

export type CallDecision = 'allow' | 'ask' | 'deny';

/**
 * Whether a connector tool call passes, asks the user or is refused (0.11, K6), from the pane's permission
 * mode and the tool's policy (pure). In `ask` mode only a policy the user set explicitly passes on its own.
 * Unknown modes behave like `ask` (the safest).
 */
export function decide(mode: string, policy: ToolPolicy | undefined): CallDecision {
  const p = policy ?? { policy: 'ask', explicit: false };
  if (p.policy === 'block') return 'deny';
  if (mode === 'bypass') return 'allow';
  if (mode === 'auto' || mode === 'acceptEdits') return p.policy === 'allow' ? 'allow' : 'ask';
  return p.policy === 'allow' && p.explicit ? 'allow' : 'ask';
}
