import { describe, expect, it } from 'vitest';
import { AgentConfigSchema, effectiveContext } from './types.js';

describe('effectiveContext', () => {
  it('defaults workers to lean', () => {
    expect(effectiveContext({ role: 'worker' })).toBe('lean');
  });

  it.each(['coordinator', 'master', 'solo'] as const)('defaults %s to full', (role) => {
    expect(effectiveContext({ role })).toBe('full');
  });

  it('lets an explicit profile win over the default', () => {
    expect(effectiveContext({ role: 'worker', context: 'full' })).toBe('full');
    expect(effectiveContext({ role: 'master', context: 'lean' })).toBe('lean');
  });
});

describe('AgentConfigSchema.context', () => {
  const base = { agent: 'claude', role: 'worker', permissionMode: 'auto' } as const;

  it('is optional', () => {
    expect(AgentConfigSchema.parse(base).context).toBeUndefined();
  });

  it('accepts full and lean only', () => {
    expect(AgentConfigSchema.parse({ ...base, context: 'lean' }).context).toBe('lean');
    expect(AgentConfigSchema.safeParse({ ...base, context: 'tiny' }).success).toBe(false);
  });
});
