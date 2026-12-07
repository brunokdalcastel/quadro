import { describe, expect, it } from 'vitest';
import { scopeItemId } from './agentManager.js';

describe('scopeItemId', () => {
  it('gives the same harness id a different id in each run', () => {
    const e = { type: 'text.done' as const, itemId: 't1', text: 'hi' };
    expect(scopeItemId(e, 'aaa')).toEqual({ ...e, itemId: 'aaa:t1' });
    expect(scopeItemId(e, 'bbb')).not.toEqual(scopeItemId(e, 'aaa'));
  });
  it('scopes tool events and leaves others alone', () => {
    expect(scopeItemId({ type: 'tool.end', itemId: 'x', ok: true }, 'r')).toMatchObject({ itemId: 'r:x' });
    const t = { type: 'turn.end' as const, reason: 'completed' as const, lastText: '' };
    expect(scopeItemId(t, 'r')).toBe(t);
  });
});
