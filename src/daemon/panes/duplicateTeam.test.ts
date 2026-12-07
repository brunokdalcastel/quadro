import { describe, expect, it } from 'vitest';
import { rectForFirstLead, rectForNewLead, teamNote } from './duplicateTeam.js';

describe('rectForNewLead', () => {
  it('places the new coordinator right of every pane, aligned with the original', () => {
    const original = { x: 0, y: 100, w: 640, h: 520 };
    const all = [original, { x: 664, y: 0, w: 640, h: 520 }, { x: 1328, y: 0, w: 640, h: 380 }];
    expect(rectForNewLead(original, all)).toEqual({ x: 1968 + 120, y: 100, w: 640, h: 520 });
  });

  it('works with no other panes', () => {
    const original = { x: 10, y: 20, w: 640, h: 520 };
    expect(rectForNewLead(original, [original])).toEqual({ x: 770, y: 20, w: 640, h: 520 });
  });
});

describe('rectForFirstLead', () => {
  it('uses the top-left on an empty canvas', () => {
    expect(rectForFirstLead([])).toEqual({ x: 80, y: 80, w: 640, h: 620 });
  });
  it('goes right of every pane, at the top row', () => {
    const r = rectForFirstLead([{ x: 0, y: 50, w: 640, h: 520 }, { x: 700, y: 300, w: 640, h: 380 }]);
    expect(r).toEqual({ x: 1340 + 120, y: 50, w: 640, h: 620 });
  });
});

describe('teamNote', () => {
  it('names the new coordinator\'s own panes by number', () => {
    const n = teamNote([{ number: 4, title: 'Documentador' }, { number: 5, title: 'Finalizador' }]);
    expect(n).toContain('painel 4 — Documentador; painel 5 — Finalizador');
    expect(n).toContain('Use somente esses painéis');
  });
});
