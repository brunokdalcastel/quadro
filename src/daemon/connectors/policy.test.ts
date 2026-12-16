import { describe, expect, it } from 'vitest';
import type { ToolPolicy } from '../../shared/connectors.js';
import { decide } from './policy.js';

const allowDefault: ToolPolicy = { policy: 'allow', explicit: false };
const allowExplicit: ToolPolicy = { policy: 'allow', explicit: true };
const ask: ToolPolicy = { policy: 'ask', explicit: false };
const block: ToolPolicy = { policy: 'block', explicit: true };

describe('decide (PRD K6 table)', () => {
  it.each([
    ['ask', allowDefault, 'ask'],
    ['ask', allowExplicit, 'allow'],
    ['ask', ask, 'ask'],
    ['ask', block, 'deny'],
    ['auto', allowDefault, 'allow'],
    ['auto', allowExplicit, 'allow'],
    ['auto', ask, 'ask'],
    ['auto', block, 'deny'],
    ['acceptEdits', allowDefault, 'allow'],
    ['acceptEdits', ask, 'ask'],
    ['acceptEdits', block, 'deny'],
    ['bypass', allowDefault, 'allow'],
    ['bypass', ask, 'allow'],
    ['bypass', block, 'deny'],
  ] as const)('mode %s, policy %j → %s', (mode, policy, out) => {
    expect(decide(mode, policy)).toBe(out);
  });

  it('a tool without a policy asks (bypass passes it)', () => {
    expect(decide('auto', undefined)).toBe('ask');
    expect(decide('bypass', undefined)).toBe('allow');
  });

  it('an unknown mode behaves like ask', () => {
    expect(decide('plan', allowDefault)).toBe('ask');
    expect(decide('plan', allowExplicit)).toBe('allow');
  });
});
