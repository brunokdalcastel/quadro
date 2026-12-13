import { describe, expect, it } from 'vitest';
import { criteriaDone, criteriaLine } from './criteria.js';

describe('criteriaLine and criteriaDone', () => {
  it('counts proved commands and checked items', () => {
    const items = [
      { kind: 'command' as const, text: 'npm test', state: 'provado' as const },
      { kind: 'check' as const, text: 'tela revisada', state: 'conferido' as const },
      { kind: 'command' as const, text: 'npm run build', state: 'falhou' as const },
    ];
    expect(criteriaLine(items)).toBe('Critérios: 2 de 3 provados');
    expect(criteriaDone(items)).toBe(false);
    expect(criteriaDone(items.slice(0, 2))).toBe(true);
    expect(criteriaDone([])).toBe(false);
  });
});
