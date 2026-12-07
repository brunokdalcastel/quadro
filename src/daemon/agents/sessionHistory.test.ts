import { describe, expect, it } from 'vitest';
import { listClosedSessions, MAX_SESSIONS_PER_PROJECT, recordClosedSession, type ClosedSession } from './sessionHistory.js';

function memSettings() {
  const m = new Map<string, unknown>();
  return {
    get: <T>(k: string) => m.get(k) as T | undefined,
    set: (k: string, v: unknown) => void m.set(k, v),
  };
}
const entry = (n: number): ClosedSession => ({ sessionId: `s${n}`, agent: 'claude', title: `t${n}`, closedAt: n });

describe('sessionHistory', () => {
  it('is empty by default and per project', () => {
    const s = memSettings();
    recordClosedSession(s, 'p1', entry(1));
    expect(listClosedSessions(s, 'p2')).toEqual([]);
    expect(listClosedSessions(s, 'p1')).toEqual([entry(1)]);
  });

  it('keeps newest first and dedupes by sessionId', () => {
    const s = memSettings();
    recordClosedSession(s, 'p', entry(1));
    recordClosedSession(s, 'p', entry(2));
    recordClosedSession(s, 'p', { ...entry(1), closedAt: 3 });
    expect(listClosedSessions(s, 'p').map((x) => [x.sessionId, x.closedAt])).toEqual([['s1', 3], ['s2', 2]]);
  });

  it('caps the list', () => {
    const s = memSettings();
    for (let i = 0; i < MAX_SESSIONS_PER_PROJECT + 5; i++) recordClosedSession(s, 'p', entry(i));
    const l = listClosedSessions(s, 'p');
    expect(l).toHaveLength(MAX_SESSIONS_PER_PROJECT);
    expect(l[0]?.sessionId).toBe(`s${MAX_SESSIONS_PER_PROJECT + 4}`);
  });
});

describe('sessionHistory scopes', () => {
  it('keeps agent and coordinator lists apart and can forget one entry', async () => {
    const { forgetClosedSession } = await import('./sessionHistory.js');
    const s = memSettings();
    recordClosedSession(s, 'p', entry(1));
    recordClosedSession(s, 'p', entry(2), 'coordinator');
    expect(listClosedSessions(s, 'p').map((x) => x.sessionId)).toEqual(['s1']);
    expect(listClosedSessions(s, 'p', 'coordinator').map((x) => x.sessionId)).toEqual(['s2']);
    expect(forgetClosedSession(s, 'p', 's2', 'coordinator')).toEqual([]);
    expect(listClosedSessions(s, 'p')).toHaveLength(1);
  });
});
