import { describe, expect, it } from 'vitest';
import { TeamCharterSchema } from '../../shared/teamCharter.js';
import { addCriterion, applyAnswers, buildCharter, DONT_SUGGESTIONS, initialWizard, stepError, toggleDont, updateRole } from './wizardModel.js';

describe('wizard model', () => {
  it('starts with criteria from the test commands and the first three suggestions', () => {
    const s = initialWizard({ testCommands: ['npm test', 'npm run typecheck'] });
    expect(s.step).toBe(1);
    expect(s.draft.done).toEqual([
      { kind: 'command', command: 'npm test', expect: 'exit0' },
      { kind: 'command', command: 'npm run typecheck', expect: 'exit0' },
    ]);
    expect(s.draft.dont).toEqual(DONT_SUGGESTIONS.slice(0, 3));
    expect(s.draft.topology).toBe('single');
    expect(s.draft.roles).toHaveLength(1);
  });
  it('requires the goal on step 1', () => {
    const s = initialWizard();
    expect(stepError(s.draft, 1)).toBeDefined();
    expect(stepError({ ...s.draft, goal: 'meta' }, 1)).toBeUndefined();
  });
  it('answers change the topology and roles', () => {
    const d = applyAnswers(initialWizard().draft, { changesCode: true, independentParts: false, secondOpinion: true }, 'claude');
    expect(d.topology).toBe('review');
    expect(d.roles.map((r) => r.agent)).toEqual([undefined, 'codex']);
  });
  it('dedups criteria and toggles dont lines', () => {
    let d = initialWizard({ testCommands: ['npm test'] }).draft;
    d = addCriterion(d, { kind: 'command', command: ' npm test ', expect: 'exit0' });
    d = addCriterion(d, { kind: 'check', text: '  ' });
    expect(d.done).toHaveLength(1);
    d = toggleDont(d, DONT_SUGGESTIONS[0] as string);
    expect(d.dont).not.toContain(DONT_SUGGESTIONS[0]);
  });
  it('builds a valid charter and round-trips it', () => {
    let d = { ...initialWizard({ testCommands: ['npm test'] }).draft, goal: 'Corrigir login', deliverable: 'PR', tokenBudget: '200.000' };
    d = updateRole(d, 0, { model: '  ' });
    const r = buildCharter(d);
    if (!('charter' in r)) throw new Error(r.error);
    expect(r.charter.limits.tokenBudget).toBe(200000);
    expect(r.charter.roles[0]?.model).toBeUndefined();
    expect(TeamCharterSchema.parse(r.charter)).toEqual(r.charter);
    const back = initialWizard({ charter: r.charter, step: 4 });
    expect(back.step).toBe(4);
    expect(back.draft.goal).toBe('Corrigir login');
  });
  it('points to the step with the error', () => {
    const r = buildCharter({ ...initialWizard().draft, goal: 'x', tokenBudget: 'muito' });
    expect(r).toMatchObject({ step: 4 });
    const dup = initialWizard().draft;
    const r2 = buildCharter({ ...dup, goal: 'x', roles: [...dup.roles, ...dup.roles] });
    expect(r2).toMatchObject({ step: 3 });
  });
});

describe('updateRole', () => {
  it('removes a key set to undefined', () => {
    const d = applyAnswers(initialWizard().draft, { changesCode: true, independentParts: false, secondOpinion: true });
    const r = updateRole(d, 1, { agent: undefined });
    expect('agent' in (r.roles[1] ?? {})).toBe(false);
  });
});
