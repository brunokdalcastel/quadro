import { describe, expect, it } from 'vitest';
import {
  charterHash,
  charterTexts,
  emptyCharter,
  renderCharter,
  renderWorkerPreamble,
  TeamCharterSchema,
  WORKER_PREAMBLE_MAX_BYTES,
  type TeamCharter,
} from './teamCharter.js';

const full = (): TeamCharter =>
  TeamCharterSchema.parse({
    version: 1,
    goal: 'Cobrir o módulo de faturas com testes',
    done: [{ kind: 'command', command: 'npm test' }, { kind: 'check', text: 'README atualizado' }],
    dont: ['Não mexer em src/legacy'],
    deliverable: 'PR com os testes',
    topology: 'review',
    roles: [
      { id: 'impl', title: 'Implementador', workerRole: 'implementer', agent: 'claude', input: 'a tarefa', output: 'o diff' },
      { id: 'rev', title: 'Revisor', workerRole: 'reviewer', agent: 'codex', output: 'lista de problemas' },
    ],
    limits: { maxParallel: 2, tokenBudget: 200_000 },
  });

describe('TeamCharterSchema', () => {
  it('fills the defaults of the PRD', () => {
    const c = emptyCharter();
    expect(c.limits).toEqual({ maxParallel: 3, isolate: 'auto' });
    expect(c.review).toEqual({ everyTasks: 10, everyDays: 14 });
    expect(c.memory).toBe('facts+decisions');
    expect(c.topology).toBe('single');
    expect(TeamCharterSchema.parse({ version: 1, done: [{ kind: 'command', command: 'npm test' }] }).done[0]).toEqual({ kind: 'command', command: 'npm test', expect: 'exit0' });
  });

  it('refuses what is over the limits', () => {
    expect(TeamCharterSchema.safeParse({ version: 1, goal: 'x'.repeat(2001) }).success).toBe(false);
    expect(TeamCharterSchema.safeParse({ version: 1, done: Array.from({ length: 11 }, () => ({ kind: 'check', text: 'a' })) }).success).toBe(false);
    expect(TeamCharterSchema.safeParse({ version: 1, dont: Array.from({ length: 16 }, () => 'a') }).success).toBe(false);
    expect(TeamCharterSchema.safeParse({ version: 1, limits: { maxParallel: 11 } }).success).toBe(false);
    expect(TeamCharterSchema.safeParse({ version: 2 }).success).toBe(false);
  });

  it('refuses two roles with the same id', () => {
    const r = TeamCharterSchema.safeParse({ version: 1, roles: [{ id: 'a', title: 'A', workerRole: 'implementer' }, { id: 'a', title: 'B', workerRole: 'reviewer' }] });
    expect(r.success).toBe(false);
  });
});

describe('renderCharter', () => {
  it('writes every part the lead needs', () => {
    const text = renderCharter(full());
    expect(text).toContain('## Team charter');
    expect(text).toContain('Goal: Cobrir o módulo de faturas com testes');
    expect(text).toContain('[command] `npm test` exits with 0');
    expect(text).toContain('[user check] README atualizado');
    expect(text).toContain('- Não mexer em src/legacy');
    expect(text).toContain('rev: Revisor (reviewer, codex)');
    expect(text).toContain('at most 2 busy workers');
    expect(text).toContain('token budget per task 200000');
    expect(text).toContain('check_done');
  });

  it('an empty charter still says the limits', () => {
    expect(renderCharter(emptyCharter())).toContain('at most 3 busy workers');
  });
});

describe('charterHash and charterTexts', () => {
  it('changes when the charter changes', () => {
    const a = full();
    expect(charterHash(a)).toBe(charterHash(full()));
    expect(charterHash({ ...a, goal: 'outra' })).not.toBe(charterHash(a));
  });

  it('lists the texts the user wrote', () => {
    const t = charterTexts(full());
    expect(t).toContain('npm test');
    expect(t).toContain('o diff');
    expect(t).not.toContain('');
  });
});

describe('renderWorkerPreamble', () => {
  it('has the role contract, what not to do and the handoff', () => {
    const c = full();
    const text = renderWorkerPreamble({ role: c.roles[1], dont: c.dont, memory: '- fact: usa pnpm', handoff: 'HANDOFF RULE' });
    expect(text).toContain('## Your role: Revisor (rev)');
    expect(text).toContain('You must deliver: lista de problemas');
    expect(text).toContain('- Não mexer em src/legacy');
    expect(text).toContain('## Project memory');
    expect(text.endsWith('HANDOFF RULE')).toBe(true);
  });

  it('stays within 6 KB, cutting the memory first', () => {
    const memory = Array.from({ length: 400 }, (_, i) => `- fact ${i}: ${'x'.repeat(40)}`).join('\n');
    const text = renderWorkerPreamble({ dont: ['a'], memory, handoff: 'HANDOFF RULE' });
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(WORKER_PREAMBLE_MAX_BYTES);
    expect(text).toContain('- a');
    expect(text).toContain('HANDOFF RULE');
    expect(text).toContain('…');
  });

  it('without role, rules or memory it is just the handoff', () => {
    expect(renderWorkerPreamble({ handoff: 'H' })).toBe('H');
  });
});
