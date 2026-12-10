import { describe, expect, it } from 'vitest';
import { contextTitle, emptySlashMenuText } from './contextLabels.js';

describe('contextTitle', () => {
  it('says to wait while the agent works', () => {
    expect(contextTitle('claude', true)).toMatch(/Espere/);
  });
  it('warns that Antigravity ignores the profile', () => {
    expect(contextTitle('antigravity', false)).toMatch(/Sem efeito no Antigravity/);
  });
  it('explains the lean profile for the other CLIs', () => {
    expect(contextTitle('codex', false)).toMatch(/sem skills/);
  });
});

describe('emptySlashMenuText', () => {
  it('only explains the empty menu of a lean Claude pane', () => {
    expect(emptySlashMenuText('claude', 'lean')).toMatch(/Painel enxuto/);
    expect(emptySlashMenuText('claude', 'full')).toBeUndefined();
    expect(emptySlashMenuText('codex', 'lean')).toBeUndefined();
  });
});
