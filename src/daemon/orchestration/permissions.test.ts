import { describe, expect, it } from 'vitest';
import { canControl } from './permissions.js';

describe('canControl', () => {
  const master = { paneId: 'm1', role: 'master' as const };
  it('lets a master control panes it owns', () => {
    expect(canControl(master, { ownerPaneId: 'm1' })).toBe(true);
  });
  it('refuses panes owned by someone else or by nobody', () => {
    expect(canControl(master, { ownerPaneId: 'm2' })).toBe(false);
    expect(canControl(master, {})).toBe(false);
  });
  it('refuses a missing target', () => {
    expect(canControl(master, undefined)).toBe(false);
  });
  it('refuses workers and solo agents even for panes that name them as owner', () => {
    expect(canControl({ paneId: 'w1', role: 'worker' }, { ownerPaneId: 'w1' })).toBe(false);
    expect(canControl({ paneId: 's1', role: 'solo' }, { ownerPaneId: 's1' })).toBe(false);
  });
});
