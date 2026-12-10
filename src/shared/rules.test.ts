import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, resolveRules, RulesFileSchema, TeamRulesSchema } from './rules.js';

const names = (r: ReturnType<typeof resolveRules>) => r.protected.map((g) => g.name);

describe('resolveRules', () => {
  it('defaults', () => {
    const r = resolveRules();
    expect(r.retryCap).toBe(3);
    expect(names(r)).toEqual(['testes', 'ci', 'instrucoes', 'quadro']);
    expect(r.alarms).toEqual({ workerSilentMin: 10, approvalWaitMin: 15 });
    expect(r.sources).toEqual({ retryCap: 'padrão', alarms: 'padrão' });
    expect(r).toEqual(DEFAULT_RULES);
  });

  it('team > project > default for the retry cap', () => {
    expect(resolveRules({ version: 1, retryCap: 5 }).retryCap).toBe(5);
    expect(resolveRules({ version: 1, retryCap: 5 }).sources.retryCap).toBe('projeto');
    const t = resolveRules({ version: 1, retryCap: 5 }, { retryCap: 2 });
    expect(t.retryCap).toBe(2);
    expect(t.sources.retryCap).toBe('time');
    expect(resolveRules(undefined, {}).sources.retryCap).toBe('padrão');
  });

  it('project groups replace by name and add new ones; quadro cannot be replaced', () => {
    const r = resolveRules({
      version: 1,
      protected: [
        { name: 'testes', paths: ['spec/**'] },
        { name: 'infra', paths: ['**/*.tf'] },
        { name: 'quadro', paths: ['nada/**'] },
      ],
      alarms: { workerSilentMin: 30 },
      testCommands: ['npm test'],
    });
    expect(r.protected.find((g) => g.name === 'testes')).toEqual({ name: 'testes', paths: ['spec/**'], source: 'projeto' });
    expect(names(r)).toEqual(['testes', 'ci', 'instrucoes', 'quadro', 'infra']);
    expect(r.protected.find((g) => g.name === 'quadro')?.paths).toEqual(['.quadro/**']);
    expect(r.alarms).toEqual({ workerSilentMin: 30, approvalWaitMin: 15 });
    expect(r.sources.alarms).toBe('projeto');
    expect(r.testCommands).toEqual(['npm test']);
  });

  it('does not mutate the defaults', () => {
    const r = resolveRules();
    r.protected[0]?.paths.push('x');
    expect(DEFAULT_RULES.protected[0]?.paths).not.toContain('x');
  });
});

describe('schemas', () => {
  it('accepts a full file and rejects unknown keys, bad versions and bad ranges', () => {
    expect(RulesFileSchema.safeParse({ version: 1, retryCap: 3, protected: [{ name: 'testes', paths: ['a'] }], testCommands: ['npm test'], alarms: { workerSilentMin: 10 } }).success).toBe(true);
    expect(RulesFileSchema.safeParse({ version: 2 }).success).toBe(false);
    expect(RulesFileSchema.safeParse({ version: 1, extra: 1 }).success).toBe(false);
    expect(RulesFileSchema.safeParse({ version: 1, retryCap: 0 }).success).toBe(false);
    expect(RulesFileSchema.safeParse({ version: 1, retryCap: 21 }).success).toBe(false);
    expect(RulesFileSchema.safeParse({ version: 1, protected: [{ name: 'a/b', paths: ['x'] }] }).success).toBe(false);
    expect(RulesFileSchema.safeParse({ version: 1, protected: [{ name: 'a', paths: [] }] }).success).toBe(false);
    expect(TeamRulesSchema.safeParse({ retryCap: 4 }).success).toBe(true);
    expect(TeamRulesSchema.safeParse({ retryCap: 99 }).success).toBe(false);
  });
});
