import { describe, expect, it } from 'vitest';
import type { Pane } from '../../shared/types.js';
import { buildLinks, linkGeometry, linkKey } from './links.js';

const r = (x: number, y: number, w = 100, h = 80) => ({ x, y, w, h });

describe('linkGeometry', () => {
  it('joins the right side of the left pane to the left side of the right pane', () => {
    const g = linkGeometry(r(0, 0), r(300, 0));
    expect(g.a).toEqual({ x: 100, y: 40 });
    expect(g.b).toEqual({ x: 300, y: 40 });
    expect(g.mid.x).toBeCloseTo(200);
    expect(g.d.startsWith('M 100.0 40.0 C')).toBe(true);
  });

  it('uses the facing sides when the target is to the left', () => {
    const g = linkGeometry(r(300, 0), r(0, 0));
    expect(g.a).toEqual({ x: 300, y: 40 });
    expect(g.b).toEqual({ x: 100, y: 40 });
  });

  it('joins bottom to top when the target is below', () => {
    const g = linkGeometry(r(0, 0), r(0, 300));
    expect(g.a).toEqual({ x: 50, y: 80 });
    expect(g.b).toEqual({ x: 50, y: 300 });
  });

  it('goes centre to centre when the panes overlap', () => {
    const g = linkGeometry(r(0, 0), r(50, 20));
    expect(g.a).toEqual({ x: 50, y: 40 });
    expect(g.b).toEqual({ x: 100, y: 60 });
  });
});

describe('buildLinks', () => {
  const base = { projectId: 'p', title: 't', rect: r(0, 0), createdAt: 0 };
  const master = { ...base, id: 'm', number: 1, kind: 'agent', config: { agent: 'claude', role: 'master', permissionMode: 'ask' } } as unknown as Pane;
  const worker = { ...base, id: 'w', number: 2, kind: 'agent', ownerPaneId: 'm', config: { agent: 'codex', role: 'worker', permissionMode: 'ask' } } as unknown as Pane;
  const term = { ...base, id: 't', number: 3, kind: 'terminal', ownerPaneId: 'm', config: { shell: 'pwsh' } } as unknown as Pane;
  const orphan = { ...base, id: 'o', number: 4, kind: 'note', ownerPaneId: 'gone', config: {} } as unknown as Pane;

  it('links each owned pane to its owner and ignores missing owners', () => {
    const links = buildLinks([master, worker, term, orphan]);
    expect(links.map((l) => l.key)).toEqual([linkKey('m', 'w'), linkKey('m', 't')]);
  });
});
