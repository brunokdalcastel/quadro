import { describe, expect, it } from 'vitest';
import type { SearchHit } from '../../shared/types.js';
import { groupHits, queryTerms, relativeTime, splitByRanges } from './searchModel.js';

const hit = (paneId: string, source: SearchHit['source'], ts: number): SearchHit => ({ source, paneId, paneNumber: 1, paneTitle: paneId, ts, snippet: 's', ranges: [] });

describe('groupHits', () => {
  it('groups by pane in the order of the newest hit, archived apart', () => {
    const g = groupHits([hit('a', 'transcript', 5), hit('b', 'note', 4), hit('a', 'transcript', 3), hit('a', 'archive', 2)]);
    expect(g.map((x) => [x.key, x.hits.length])).toEqual([
      ['a', 2],
      ['b', 1],
      ['a:archive', 1],
    ]);
    expect(g[2]?.archived).toBe(true);
  });
});

describe('relativeTime', () => {
  const now = new Date(2026, 10, 26, 12, 0, 0).getTime();
  it('formats by distance', () => {
    expect(relativeTime(now - 10_000, now)).toBe('agora');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('há 5 min');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('há 3 h');
    expect(relativeTime(now - 26 * 3_600_000, now)).toBe('ontem');
    expect(relativeTime(now - 4 * 86_400_000, now)).toBe('há 4 dias');
    expect(relativeTime(new Date(2026, 0, 5).getTime(), now)).toBe('05/01/2026');
  });
});

describe('splitByRanges', () => {
  it('marks the ranges, handling overlaps and clamping to the text', () => {
    expect(
      splitByRanges('abcdefgh', [
        [5, 7],
        [1, 3],
        [2, 4],
        [7, 99],
      ]),
    ).toEqual([
      { text: 'a', mark: false },
      { text: 'bc', mark: true },
      { text: 'd', mark: true },
      { text: 'e', mark: false },
      { text: 'fg', mark: true },
      { text: 'h', mark: true },
    ]);
    expect(splitByRanges('abc', [])).toEqual([{ text: 'abc', mark: false }]);
  });
});

describe('queryTerms', () => {
  it('splits and drops FTS syntax', () => {
    expect(queryTerms(' "erro"  build* ')).toEqual(['erro', 'build']);
  });
});
