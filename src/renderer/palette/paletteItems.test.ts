import { describe, expect, it, vi } from 'vitest';
import type { Pane, Project } from '../../shared/types.js';
import { buildPaletteItems, type PaletteActions } from './paletteItems.js';

const rect = { x: 0, y: 0, w: 100, h: 100 };
const project = (id: string, name: string): Project => ({ id, name, path: `C:/p/${name}`, openedAt: 1, isOpen: true, viewport: { x: 0, y: 0, zoom: 1 } });
const agent = (id: string, n: number, role: 'master' | 'worker' | 'solo' | 'coordinator', extra: Partial<Pane> = {}): Pane =>
  ({ id, projectId: 'p1', title: `Agente ${n}`, number: n, rect, createdAt: n, kind: 'agent', config: { agent: 'codex', role, permissionMode: 'ask' }, ...extra }) as Pane;
const term = (id: string, n: number): Pane => ({ id, projectId: 'p1', title: `Terminal ${n}`, number: n, rect, createdAt: n, kind: 'terminal', config: { shell: 'pwsh', cwd: 'C:/' } });

function actions(): PaletteActions {
  return {
    focusPane: vi.fn(),
    showPanes: vi.fn(),
    setActive: vi.fn(),
    newAgent: vi.fn(),
    newTeam: vi.fn(),
    newTerminal: vi.fn(),
    newNote: vi.fn(),
    openSearch: vi.fn(),
    openTimeline: vi.fn(),
    openPrompts: vi.fn(),
    openSettings: vi.fn(),
    insertPrompt: vi.fn(),
    newTeamFromTemplate: vi.fn(),
    exportFocused: vi.fn(),
  };
}

const panes: Pane[] = [
  term('t', 3),
  agent('lead', 1, 'master'),
  agent('w', 2, 'worker', { ownerPaneId: 'lead' }),
  agent('coord', 0, 'coordinator', { hidden: true }),
  { id: 'lbl', projectId: 'p1', title: 'Título', number: 4, rect, createdAt: 4, kind: 'label', config: {} },
];
const prompts = [{ id: 'pr', title: 'Revisar', body: 'Revise o código', updatedAt: 1 }];

describe('buildPaletteItems', () => {
  it('lists visible panes by number, without hidden panes or canvas titles', () => {
    const items = buildPaletteItems({ projects: [project('p1', 'A')], activeProjectId: 'p1', panes, prompts, agentFocused: false }, actions());
    const ps = items.filter((i) => i.kind === 'pane');
    expect(ps.map((i) => i.label)).toEqual(['#1 Agente 1', '#2 Agente 2', '#3 Terminal 3']);
    expect(ps[0]?.detail).toBe('líder de time · Codex');
    expect(ps[0]?.number).toBe(1);
    expect(items.some((i) => i.id === 'pane:coord' || i.id === 'pane:lbl')).toBe(false);
  });

  it('has the actions, a team per lead and the other projects', () => {
    const act = actions();
    const items = buildPaletteItems({ projects: [project('p1', 'A'), project('p2', 'B')], activeProjectId: 'p1', panes, prompts, agentFocused: false }, act);
    const ids = items.map((i) => i.id);
    for (const a of ['action:new-agent', 'action:new-team', 'action:new-terminal', 'action:new-note', 'action:search', 'action:timeline', 'action:prompts', 'action:settings']) {
      expect(ids).toContain(a);
    }
    expect(ids).toContain('project:p2');
    expect(ids).not.toContain('project:p1');
    const team = items.find((i) => i.id === 'team:lead');
    expect(team?.detail).toBe('#1 · 1 membro');
    team?.run();
    expect(act.showPanes).toHaveBeenCalledWith('p1', ['lead', 'w']);
    items.find((i) => i.id === 'pane:t')?.run();
    expect(act.focusPane).toHaveBeenCalledWith('p1', 't');
    items.find((i) => i.id === 'project:p2')?.run();
    expect(act.setActive).toHaveBeenCalledWith('p2');
  });

  it('saved prompts only when an agent has focus', () => {
    const act = actions();
    expect(buildPaletteItems({ projects: [], activeProjectId: 'p1', panes, prompts, agentFocused: false }, act).some((i) => i.kind === 'prompt')).toBe(false);
    const withFocus = buildPaletteItems({ projects: [], activeProjectId: 'p1', panes, prompts, agentFocused: true }, act);
    withFocus.find((i) => i.id === 'prompt:pr')?.run();
    expect(act.insertPrompt).toHaveBeenCalledWith('Revise o código');
  });

  it('lists team templates and the export of the focused agent', () => {
    const act = actions();
    const templates = [
      { id: 'tp', name: 'Time de OS', createdAt: 1, lead: { agent: 'claude' as const, permissionMode: 'auto', title: 'L' }, workers: [{ agent: 'codex' as const, title: 'W' }] },
    ];
    const items = buildPaletteItems({ projects: [], activeProjectId: 'p1', panes, prompts, agentFocused: false, templates }, act);
    const t = items.find((i) => i.id === 'template:tp');
    expect(t).toMatchObject({ label: 'Novo time: Time de OS', detail: 'modelo · 2 agentes' });
    t?.run();
    expect(act.newTeamFromTemplate).toHaveBeenCalledWith('tp');
    expect(items.some((i) => i.id === 'action:export')).toBe(false);
    const focused = buildPaletteItems({ projects: [], activeProjectId: 'p1', panes, prompts, agentFocused: true, templates }, act);
    focused.find((i) => i.id === 'action:export')?.run();
    expect(act.exportFocused).toHaveBeenCalled();
    // Without a project there is nowhere to open a template.
    expect(buildPaletteItems({ projects: [], activeProjectId: undefined, panes: [], prompts, agentFocused: false, templates }, act).some((i) => i.id === 'template:tp')).toBe(false);
  });

  it('without a project only the global actions remain', () => {
    const items = buildPaletteItems({ projects: [], activeProjectId: undefined, panes: [], prompts, agentFocused: false }, actions());
    expect(items.map((i) => i.id)).toEqual(['action:prompts', 'action:settings']);
  });
});
