import { describe, expect, it } from 'vitest';
import { fuzzyScore, PALETTE_LIMIT, pushRecent, rankItems, type PaletteItem } from './fuzzy.js';

const item = (id: string, label: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({ id, kind: 'pane', label, run: () => undefined, ...extra });

describe('fuzzyScore', () => {
  it('matches a subsequence ignoring case and accents, null otherwise', () => {
    expect(fuzzyScore('acao', 'Ação rápida')).not.toBeNull();
    expect(fuzzyScore('ÇÃO', 'acao')).not.toBeNull();
    expect(fuzzyScore('nvag', 'Novo agente')).not.toBeNull();
    expect(fuzzyScore('xyz', 'Novo agente')).toBeNull();
    expect(fuzzyScore('agente novo', 'Novo agente')).toBeNull();
  });
  it('an empty query matches everything with 0', () => {
    expect(fuzzyScore('  ', 'qualquer')).toBe(0);
  });
  it('prefix > word start > middle > scattered', () => {
    const prefix = fuzzyScore('comp', 'Compras') ?? -1;
    const word = fuzzyScore('comp', 'Novo Compilador') ?? -1;
    const middle = fuzzyScore('comp', 'Descompactar') ?? -1;
    const scattered = fuzzyScore('comp', 'Configurar o mapa') ?? -1;
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(scattered);
    expect(scattered).toBeGreaterThan(-1);
  });
  it('ignores spaces in the query', () => {
    expect(fuzzyScore('novoag', 'Novo agente')).not.toBeNull();
    expect(fuzzyScore('novo ag', 'Novo agente')).not.toBeNull();
  });
});

describe('rankItems', () => {
  const items = [
    item('a', '#1 Backend', { number: 1 }),
    item('b', '#2 Compras', { number: 2 }),
    item('c', '#12 Frontend', { number: 12 }),
    item('d', 'Configurar compilação', { kind: 'action' }),
    item('e', '#3 Notas', { number: 3, detail: 'nota' }),
  ];

  it('"12" puts pane 12 first', () => {
    expect(rankItems('12', items)[0]?.id).toBe('c');
    expect(rankItems('#12', items)[0]?.id).toBe('c');
  });
  it('"comp" puts "Compras" first', () => {
    expect(rankItems('comp', items)[0]?.label).toBe('#2 Compras');
  });
  it('accents do not matter', () => {
    expect(rankItems('compilacao', items)[0]?.id).toBe('d');
  });
  it('the detail matches but counts less than the label', () => {
    const r = rankItems('nota', [item('y', '#3 Algo', { detail: 'nota' }), item('x', 'Nota fiscal')]);
    expect(r.map((i) => i.id)).toEqual(['x', 'y']);
  });
  it('empty query: recents first, then the natural order, unknown recents skipped', () => {
    expect(rankItems('', items, ['e', 'zz', 'b']).map((i) => i.id)).toEqual(['e', 'b', 'a', 'c', 'd']);
  });
  it('a recent item wins a tie', () => {
    const tie = [item('p', 'Alfa'), item('q', 'Alfa')];
    expect(rankItems('alfa', tie, ['q'])[0]?.id).toBe('q');
    expect(rankItems('alfa', tie)[0]?.id).toBe('p');
  });
  it('drops non-matches and keeps at most the limit', () => {
    expect(rankItems('zzz', items)).toEqual([]);
    const many = Array.from({ length: 80 }, (_, i) => item(`i${i}`, `Painel ${i}`));
    expect(rankItems('painel', many)).toHaveLength(PALETTE_LIMIT);
    expect(rankItems('', many)).toHaveLength(PALETTE_LIMIT);
  });
});

describe('pushRecent', () => {
  it('moves to the front without duplicates, capped', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(pushRecent(['a', 'b'], 'c', 2)).toEqual(['c', 'a']);
  });
});
