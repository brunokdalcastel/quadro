import { describe, expect, it } from 'vitest';
import { transcriptItem } from './agentManager.js';

describe('transcriptItem (user)', () => {
  it('stores no meta for a plain user message', () => {
    expect(transcriptItem({ type: 'user', text: 'hi' })).toEqual({ kind: 'user', text: 'hi', meta: undefined });
  });

  it('stores the sender and the thumbs', () => {
    const from = { role: 'lead', paneId: 'p1', number: 3, title: 'Lead', agent: 'codex' } as const;
    expect(transcriptItem({ type: 'user', text: 'x', thumbs: ['data:a'], from })).toEqual({ kind: 'user', text: 'x', meta: { thumbs: ['data:a'], from } });
  });
});
