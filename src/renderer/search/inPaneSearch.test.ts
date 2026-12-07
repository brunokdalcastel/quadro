import { describe, expect, it } from 'vitest';
import type { Item } from '../panes/agent/transcriptModel.js';
import { FIND_MAX, findInItems, itemText } from './inPaneSearch.js';

let key = 0;
const user = (text: string): Item => ({ key: ++key, ts: 0, kind: 'user', text });
const asst = (text: string): Item => ({ key: ++key, ts: 0, kind: 'assistant', itemId: 'i', text, streaming: false });
const tool = (): Item => ({ key: ++key, ts: 0, kind: 'tool', itemId: 't', name: 'Bash', input: { command: 'echo erro' }, done: true, ok: true, output: 'erro' });

describe('findInItems', () => {
  it('finds every occurrence in order with offsets in the original text', () => {
    const items = [user('Corrija o erro'), tool(), asst('Erro 1 e ERRO 2')];
    expect(findInItems(items, 'erro')).toEqual([
      { itemIndex: 0, start: 10, end: 14 },
      { itemIndex: 2, start: 0, end: 4 },
      { itemIndex: 2, start: 9, end: 13 },
    ]);
  });
  it('ignores accents in both directions and keeps original offsets', () => {
    const text = 'A ação e a acao';
    const m = findInItems([asst(text)], 'AÇÃO');
    expect(m.map((x) => text.slice(x.start, x.end))).toEqual(['ação', 'acao']);
  });
  it('characters outside the BMP keep offsets right', () => {
    const text = '\u{1F642} olá mundo';
    const [m] = findInItems([asst(text)], 'ola');
    expect(m && text.slice(m.start, m.end)).toBe('olá');
  });
  it('empty query or no match: nothing; tools and turn ends are not searched', () => {
    expect(findInItems([asst('abc')], '  ')).toEqual([]);
    expect(findInItems([asst('abc')], 'x')).toEqual([]);
    expect(findInItems([tool()], 'erro')).toEqual([]);
    expect(itemText({ key: 1, ts: 0, kind: 'turnEnd', reason: 'completed' })).toBe('');
  });
  it('is capped', () => {
    expect(findInItems([asst('a'.repeat(FIND_MAX + 50))], 'a')).toHaveLength(FIND_MAX);
  });
});
