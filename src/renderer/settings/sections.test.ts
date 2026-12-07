import { describe, expect, it } from 'vitest';
import { isSettingsShortcut, resolveSection, SETTINGS_SECTIONS, type SettingsSection } from './sections.js';

type Mods = Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>>;
const key = (k: string, mods: Mods = {}) => ({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });

describe('settings sections', () => {
  it('starts with Atualizações and has unique ids', () => {
    expect(SETTINGS_SECTIONS[0]?.id).toBe('updates');
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.id)).size).toBe(SETTINGS_SECTIONS.length);
  });

  it('resolves known ids and falls back to the first section', () => {
    const list = [
      { id: 'updates', label: 'A', icon: 'gear', title: 'A', subtitle: '' },
      { id: 'other', label: 'B', icon: 'gear', title: 'B', subtitle: '' },
    ] as unknown as SettingsSection[];
    expect(resolveSection('other', list).label).toBe('B');
    expect(resolveSection('nope', list).label).toBe('A');
    expect(resolveSection(null, list).label).toBe('A');
    expect(() => resolveSection('x', [])).toThrow();
  });

  it('recognizes only plain Ctrl+,', () => {
    expect(isSettingsShortcut(key(',', { ctrlKey: true }))).toBe(true);
    expect(isSettingsShortcut(key(','))).toBe(false);
    expect(isSettingsShortcut(key(',', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSettingsShortcut(key('.', { ctrlKey: true }))).toBe(false);
  });
});
