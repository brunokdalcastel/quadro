import { describe, expect, it } from 'vitest';
import { paletteShortcut } from './shortcuts.js';

const ev = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key,
  ctrlKey: mods.ctrl ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  metaKey: false,
});

describe('paletteShortcut', () => {
  it('Ctrl+K opens the palette outside a terminal only', () => {
    expect(paletteShortcut(ev('k', { ctrl: true }), false)).toBe('palette');
    expect(paletteShortcut(ev('k', { ctrl: true }), true)).toBeUndefined();
  });
  it('Ctrl+Shift+K opens it anywhere', () => {
    expect(paletteShortcut(ev('K', { ctrl: true, shift: true }), true)).toBe('palette');
  });
  it('Ctrl+Shift+F is the project search; other keys are nothing', () => {
    expect(paletteShortcut(ev('F', { ctrl: true, shift: true }), true)).toBe('search');
    expect(paletteShortcut(ev('f', { ctrl: true }), false)).toBeUndefined();
    expect(paletteShortcut(ev('k'), false)).toBeUndefined();
    expect(paletteShortcut(ev('k', { ctrl: true, alt: true }), false)).toBeUndefined();
  });
});
