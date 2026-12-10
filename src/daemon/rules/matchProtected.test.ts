import { describe, expect, it } from 'vitest';
import { resolveRules } from '../../shared/rules.js';
import { matchesProtected } from './matchProtected.js';

describe('matchesProtected', () => {
  const g = resolveRules().protected;
  const hit = (p: string) => matchesProtected(p, g)?.name;

  it('matches tests anywhere, with either separator', () => {
    expect(hit('src/a.test.ts')).toBe('testes');
    expect(hit('src\\a.spec.tsx')).toBe('testes');
    expect(hit('tests/x/y.ts')).toBe('testes');
    expect(hit('pkg/__tests__/z.js')).toBe('testes');
    expect(hit('./tests/a.ts')).toBe('testes');
    expect(hit('/tests/a.ts')).toBe('testes');
  });
  it('is case-insensitive', () => {
    expect(hit('Tests/X.TS')).toBe('testes');
    expect(hit('claude.md')).toBe('instrucoes');
  });
  it('root versus subfolder', () => {
    expect(hit('azure-pipelines.yml')).toBe('ci');
    expect(hit('sub/azure-pipelines.yml')).toBeUndefined();
    expect(hit('.github/workflows/ci.yml')).toBe('ci');
    expect(hit('CLAUDE.md')).toBe('instrucoes');
    expect(hit('docs/AGENTS.md')).toBe('instrucoes');
    expect(hit('.quadro/regras.json')).toBe('quadro');
  });
  it('lets ordinary files through and ignores escapes', () => {
    expect(hit('src/b.ts')).toBeUndefined();
    expect(hit('src/contest.ts')).toBeUndefined();
    expect(hit('../tests/a.ts')).toBeUndefined();
    expect(hit('')).toBeUndefined();
  });
});
