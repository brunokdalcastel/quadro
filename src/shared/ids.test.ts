import { describe, expect, it } from 'vitest';
import { newId, newSecret } from './ids.js';

describe('ids', () => {
  it('prefixes ids and keeps them unique', () => {
    const a = newId('pane');
    const b = newId('pane');
    expect(a).toMatch(/^pane_[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
    expect(newId('prj').startsWith('prj_')).toBe(true);
  });

  it('generates 32-byte base64url secrets', () => {
    const s = newSecret();
    expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSecret()).not.toBe(s);
  });
});
