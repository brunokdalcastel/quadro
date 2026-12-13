import { describe, expect, it } from 'vitest';
import { taskLine } from './tokens.js';

describe('taskLine', () => {
  it('shows the task tokens with or without a budget', () => {
    expect(taskLine({ tokens: 180_000, budget: 300_000, active: true })).toBe('Tarefa: 180 mil de 300 mil tokens');
    expect(taskLine({ tokens: 12_000, active: false })).toBe('Última tarefa: 12 mil tokens');
    expect(taskLine({ tokens: null, active: true })).toBe('Tarefa: sem dado');
  });
});
