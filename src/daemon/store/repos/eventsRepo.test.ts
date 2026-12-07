import { describe, expect, it } from 'vitest';
import { openDb } from '../db.js';
import { createEventsRepo } from './eventsRepo.js';

const ev = (projectId: string, i: number, extra: Record<string, unknown> = {}) => ({
  projectId,
  ts: i,
  kind: 'turn.started' as const,
  paneId: `pane${i % 3}`,
  data: { i },
  ...extra,
});

describe('events repo', () => {
  it('appends and lists newest first, with typed optional fields', () => {
    const repo = createEventsRepo(openDb(':memory:'));
    const a = repo.append({ projectId: 'p', ts: 1, kind: 'pane.created', paneId: 'x', paneNumber: 2, paneTitle: 'Dev', teamId: 't', data: { paneKind: 'agent' } });
    repo.append({ projectId: 'p', ts: 2, kind: 'error', data: { text: 'boom' } });
    const list = repo.list('p');
    expect(list.map((e) => e.ts)).toEqual([2, 1]);
    expect(list[1]).toEqual({ id: a.id, projectId: 'p', ts: 1, kind: 'pane.created', paneId: 'x', paneNumber: 2, paneTitle: 'Dev', teamId: 't', data: { paneKind: 'agent' } });
    expect(list[0]).not.toHaveProperty('paneId');
  });

  it('paginates with before and filters by pane, team and kinds', () => {
    const repo = createEventsRepo(openDb(':memory:'));
    for (let i = 1; i <= 30; i++) repo.append(ev('p', i, { teamId: i % 2 ? 'odd' : 'even', kind: i % 5 === 0 ? 'error' : 'turn.started' }));
    const page1 = repo.list('p', { limit: 10 });
    expect(page1.map((e) => e.ts)).toEqual([30, 29, 28, 27, 26, 25, 24, 23, 22, 21]);
    const page2 = repo.list('p', { limit: 10, before: page1.at(-1)?.id as number });
    expect(page2.map((e) => e.ts)).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11]);
    expect(repo.list('p', { paneId: 'pane0' }).every((e) => e.paneId === 'pane0')).toBe(true);
    expect(repo.list('p', { teamId: 'odd' })).toHaveLength(15);
    expect(repo.list('p', { kinds: ['error'] }).map((e) => e.ts)).toEqual([30, 25, 20, 15, 10, 5]);
    expect(repo.list('other')).toEqual([]);
  });

  it('keeps the newest 5000 per project (trimmed every 100 appends) without touching other projects', () => {
    const repo = createEventsRepo(openDb(':memory:'));
    repo.append(ev('q', 0));
    for (let i = 1; i <= 5150; i++) repo.append(ev('p', i));
    // trimmed at the 5100th append to the newest 5000, plus the 50 appended since
    expect(repo.count('p')).toBe(5050);
    expect(repo.list('p', { limit: 1 })[0]?.ts).toBe(5150);
    expect(repo.count('q')).toBe(1);
  });

  it('honours a smaller cap', () => {
    const repo = createEventsRepo(openDb(':memory:'), 10);
    for (let i = 1; i <= 100; i++) repo.append(ev('p', i));
    expect(repo.count('p')).toBe(10);
    expect(repo.list('p').map((e) => e.ts)).toEqual([100, 99, 98, 97, 96, 95, 94, 93, 92, 91]);
  });
});
