import { describe, expect, it } from 'vitest';
import { applyCommand, filterCommands, slashQuery } from './slashMenu.js';

const cmds = [
  { name: 'grilling', description: 'Grill the user about a plan' },
  { name: 'grill-me' },
  { name: 'review', description: 'Review a pull request' },
  { name: 'everything-claude-code:code-review' },
  { name: 'compact' },
  { name: 'penwise', description: 'Notas e tarefas' },
];

describe('slashQuery', () => {
  it('opens only while the caret is in the first word starting with /', () => {
    expect(slashQuery('/', 1)).toBe('');
    expect(slashQuery('/gri', 4)).toBe('gri');
    expect(slashQuery('/gri ola', 4)).toBe('gri');
    expect(slashQuery('/gri ola', 6)).toBeNull();
    expect(slashQuery('ola /gri', 8)).toBeNull();
    expect(slashQuery('', 0)).toBeNull();
    expect(slashQuery('/gri', 0)).toBeNull();
  });
});

describe('filterCommands', () => {
  it('lists everything alphabetically for an empty query', () => {
    expect(filterCommands(cmds, '').map((c) => c.name)).toEqual([
      'compact',
      'everything-claude-code:code-review',
      'grill-me',
      'grilling',
      'penwise',
      'review',
    ]);
  });

  it('ranks exact, then prefix (also after the plugin colon), then contains, then description', () => {
    expect(filterCommands(cmds, 'review').map((c) => c.name)).toEqual(['review', 'everything-claude-code:code-review']);
    expect(filterCommands(cmds, 'code').map((c) => c.name)).toEqual(['everything-claude-code:code-review']);
    expect(filterCommands(cmds, 'GRILL').map((c) => c.name)).toEqual(['grill-me', 'grilling']);
    expect(filterCommands(cmds, 'tarefas').map((c) => c.name)).toEqual(['penwise']);
    expect(filterCommands(cmds, 'zzz')).toEqual([]);
  });

  it('respects the limit', () => {
    expect(filterCommands(cmds, '', 2)).toHaveLength(2);
  });
});

describe('applyCommand', () => {
  it('replaces the first word and keeps the rest', () => {
    expect(applyCommand('/gri', 'grilling')).toEqual({ text: '/grilling ', caret: 10 });
    expect(applyCommand('/gri  revisar o plano', 'grilling')).toEqual({ text: '/grilling revisar o plano', caret: 10 });
    expect(applyCommand('/', 'compact')).toEqual({ text: '/compact ', caret: 9 });
  });
});
