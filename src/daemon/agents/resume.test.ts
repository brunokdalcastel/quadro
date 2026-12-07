import { describe, expect, it } from 'vitest';
import type { Pane } from '../../shared/types.js';
import { ResumeTracker } from './resume.js';

const pane = (kind: 'terminal' | 'note', createdAt: number): Pane =>
  ({ id: 'p1', kind, createdAt, projectId: 'x', title: 't', number: 1, rect: { x: 0, y: 0, w: 1, h: 1 }, config: {} }) as unknown as Pane;

describe('ResumeTracker', () => {
  const t = new ResumeTracker(1000);
  it('flags terminals from a previous boot', () => {
    expect(t.isStaleTerminal(pane('terminal', 500), false)).toBe(true);
  });
  it('ignores panes created after boot, running sessions and other kinds', () => {
    expect(t.isStaleTerminal(pane('terminal', 1500), false)).toBe(false);
    expect(t.isStaleTerminal(pane('terminal', 500), true)).toBe(false);
    expect(t.isStaleTerminal(pane('note', 500), false)).toBe(false);
  });
  it('stops flagging once revived', () => {
    const r = new ResumeTracker(1000);
    r.markRevived('p1');
    expect(r.isStaleTerminal(pane('terminal', 500), false)).toBe(false);
  });
});
