import { describe, expect, it } from 'vitest';
import { emptyCharter, TeamCharterSchema } from './teamCharter.js';
import { firstGapStep, pillarCount, pillarStatus, suggestTopology, type PillarContext } from './pillars.js';

const ctx = (over: Partial<PillarContext['team']> = {}, testCommands: string[] = []): PillarContext => ({
  rules: { retryCap: 3, protectedGroups: 4, testCommands },
  team: { implementers: 0, isolatedImplementers: 0, reviewers: 0, ...over },
});

describe('suggestTopology', () => {
  it('investigator when the task does not change code', () => {
    const s = suggestTopology({ changesCode: false, independentParts: true, secondOpinion: true });
    expect(s.topology).toBe('single');
    expect(s.roles.map((r) => r.workerRole)).toEqual(['investigator']);
  });
  it('two isolated implementers for independent parts, plus a reviewer of another CLI', () => {
    expect(suggestTopology({ changesCode: true, independentParts: true, secondOpinion: false }).roles).toHaveLength(2);
    const s = suggestTopology({ changesCode: true, independentParts: true, secondOpinion: true }, 'claude');
    expect(s.topology).toBe('parallel');
    expect(s.roles.at(-1)).toMatchObject({ workerRole: 'reviewer', agent: 'codex' });
  });
  it('review with the other CLI for a second opinion', () => {
    const s = suggestTopology({ changesCode: true, independentParts: false, secondOpinion: true }, 'codex');
    expect(s.topology).toBe('review');
    expect(s.roles[1]).toMatchObject({ workerRole: 'reviewer', agent: 'claude' });
  });
  it('in doubt, one implementer', () => {
    const s = suggestTopology({ changesCode: true, independentParts: false, secondOpinion: false });
    expect(s.topology).toBe('single');
    expect(s.reason).toMatch(/Comece com 1/);
  });
  it('every suggestion is a valid charter', () => {
    for (const changesCode of [true, false])
      for (const independentParts of [true, false])
        for (const secondOpinion of [true, false]) {
          const s = suggestTopology({ changesCode, independentParts, secondOpinion });
          expect(TeamCharterSchema.safeParse({ version: 1, topology: s.topology, roles: s.roles }).success).toBe(true);
        }
  });
});

describe('pillarStatus', () => {
  it('without a charter only the defaults count', () => {
    const items = pillarStatus(undefined, ctx());
    expect(items).toHaveLength(8);
    expect(items.map((i) => i.state)).toEqual(['falta', 'falta', 'atenção', 'atenção', 'ok', 'falta', 'atenção', 'atenção']);
    expect(pillarCount(items)).toBe(1);
    expect(firstGapStep(items)).toBe(1);
  });
  it('a full charter covers all 8', () => {
    const c = TeamCharterSchema.parse({
      version: 1,
      goal: 'Corrigir o login',
      deliverable: 'PR em rascunho',
      done: [{ kind: 'command', command: 'npm test' }],
      topology: 'review',
      roles: suggestTopology({ changesCode: true, independentParts: false, secondOpinion: true }).roles,
      limits: { tokenBudget: 200000 },
    });
    const items = pillarStatus(c, ctx({ implementers: 1 }));
    expect(items.filter((i) => i.state !== 'ok')).toEqual([]);
    expect(pillarCount(items)).toBe(8);
  });
  it('flags implementers sharing a folder when isolation is off', () => {
    const c = TeamCharterSchema.parse({ version: 1, goal: 'x', limits: { isolate: 'never' } });
    expect(pillarStatus(c, ctx({ implementers: 2, isolatedImplementers: 0 }))[4]?.state).toBe('atenção');
    expect(pillarStatus(c, ctx({ implementers: 2, isolatedImplementers: 2 }))[4]?.state).toBe('atenção');
    const auto = TeamCharterSchema.parse({ version: 1, goal: 'x' });
    expect(pillarStatus(auto, ctx({ implementers: 2, isolatedImplementers: 1 }))[4]?.state).toBe('ok');
  });
  it('P6: a reviewer in the team counts; only manual checks is a warning', () => {
    expect(pillarStatus(undefined, ctx({ reviewers: 1 }))[5]?.state).toBe('ok');
    const c = TeamCharterSchema.parse({ version: 1, goal: 'x', done: [{ kind: 'check', text: 'tela revisada' }] });
    expect(pillarStatus(c, ctx())[5]?.state).toBe('atenção');
    expect(pillarStatus(undefined, ctx({}, ['npm test']))[5]?.state).toBe('atenção');
  });
  it('goal without deliverable points to step 2; memory none is a warning', () => {
    const c = { ...emptyCharter(), goal: 'x', memory: 'none' as const };
    const items = pillarStatus(c, ctx());
    expect(items[0]).toMatchObject({ state: 'atenção', step: 2 });
    expect(items[3]?.state).toBe('atenção');
  });
});
