import { describe, expect, it } from 'vitest';
import { fold, foldIndexed, originalRange } from './textFold.js';

describe('textFold', () => {
  it('folds case and accents', () => {
    expect(fold('Ação ÉÇ')).toBe('acao ec');
  });
  it('maps folded ranges back to the original, also after a surrogate pair', () => {
    const text = 'x\u{1F642}Ação';
    const { flat, owner } = foldIndexed(text);
    expect(flat).toBe('x\u{1F642}acao');
    const at = flat.indexOf('acao');
    const [s, e] = originalRange(owner, at, at + 4);
    expect(text.slice(s, e)).toBe('Ação');
  });
  it('a character that folds to two keeps whole-character ranges', () => {
    const text = 'aİb'; // İ lower-cases to "i" + combining dot, the mark is dropped
    const { flat, owner } = foldIndexed(text);
    expect(flat).toBe('aib');
    const [s, e] = originalRange(owner, 1, 2);
    expect(text.slice(s, e)).toBe('İ');
  });
});
