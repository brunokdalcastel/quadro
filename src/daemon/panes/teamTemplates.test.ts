import { describe, expect, it } from 'vitest';
import { TEAM_TEMPLATES_MAX } from '../../shared/teamTemplates.js';
import type { Pane } from '../../shared/types.js';
import type { AgentManager } from '../agents/agentManager.js';
import { nullLogger } from '../log.js';
import { RpcRouter } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createStore, type Store } from '../store/index.js';
import { duplicateTeam, teamNote } from './duplicateTeam.js';
import { createFromTemplate, deleteTemplate, listTemplates, renameTemplate, saveTemplate, TeamTemplateError, templateFromTeam } from './teamTemplates.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

/** Records what was started and sent; the transcript stays empty (nothing is persisted). */
class FakeAgents {
  readonly started: string[] = [];
  readonly sent: { paneId: string; text: string }[] = [];
  failAgent: string | undefined;
  constructor(private readonly store: Store) {}
  async start(id: string) {
    const p = this.store.panes.get(id) as AgentPane;
    if (p.config.agent === this.failAgent) throw new Error('not installed');
    this.started.push(id);
  }
  async send(id: string, text: string) {
    this.sent.push({ paneId: id, text });
  }
  async models(kind: string) {
    return ({ claude: ['opus', 'sonnet'], codex: ['gpt-x'], agy: [] } as Record<string, string[]>)[kind] ?? [];
  }
}

function setup() {
  const store = createStore(openDb(':memory:'));
  const router = new RpcRouter(nullLogger);
  const fake = new FakeAgents(store);
  const agents = fake as unknown as AgentManager;
  const deps = { store, router, agents, models: (k: 'claude' | 'codex' | 'agy') => fake.models(k) };
  const a = store.projects.open('C:\\tmp\\A');
  const b = store.projects.open('C:\\tmp\\B');
  const rect = { x: 0, y: 0, w: 640, h: 520 };
  const lead = store.panes.create({
    projectId: a.id,
    kind: 'agent',
    title: 'Líder OS',
    rect,
    config: { agent: 'claude', role: 'master', permissionMode: 'ask', model: 'opus' },
  }) as AgentPane;
  // The lead's briefing, as a duplicated team stores it (with the Quadro's note appended).
  store.transcript.append(lead.id, [{ kind: 'user', text: `Organize as OS\n\n${teamNote([{ number: 9, title: 'x' }])}` }, { kind: 'text', text: 'ok' }]);
  const mk = (title: string, config: AgentPane['config']) =>
    store.panes.create({ projectId: a.id, kind: 'agent', title, rect, ownerPaneId: lead.id, config }) as AgentPane;
  mk('Revisor', { agent: 'codex', role: 'worker', permissionMode: 'auto', model: 'gpt-x', briefing: 'Revise tudo' });
  mk('Pesquisador', { agent: 'antigravity', role: 'worker', permissionMode: 'auto' });
  return { store, fake, deps, a, b, lead };
}

describe('team templates', () => {
  it('round-trips a team into another project without its transcript', async () => {
    const { store, fake, deps, b, lead } = setup();
    const t = saveTemplate(store, lead.id, '  Time de OS  ');
    expect(t.name).toBe('Time de OS');
    expect(t.lead).toEqual({ agent: 'claude', model: 'opus', permissionMode: 'ask', title: 'Líder OS', briefing: 'Organize as OS' });
    expect(t.workers).toEqual([
      { agent: 'codex', model: 'gpt-x', permissionMode: 'auto', title: 'Revisor', briefing: 'Revise tudo' },
      { agent: 'antigravity', permissionMode: 'auto', title: 'Pesquisador' },
    ]);
    expect(JSON.stringify(t)).not.toContain('"ok"');

    const { pane, warnings } = await createFromTemplate(deps, b.id, t.id);
    expect(warnings).toEqual([]);
    expect(pane.projectId).toBe(b.id);
    expect(pane.config).toMatchObject({ agent: 'claude', model: 'opus', role: 'master', permissionMode: 'ask' });
    const workers = store.panes.listVisible(b.id).filter((p) => p.ownerPaneId === pane.id) as AgentPane[];
    expect(workers.map((w) => [w.title, w.config.agent, w.config.model, w.config.briefing])).toEqual([
      ['Revisor', 'codex', 'gpt-x', 'Revise tudo'],
      ['Pesquisador', 'antigravity', undefined, undefined],
    ]);
    for (const p of [pane, ...workers]) expect(store.transcript.count(p.id)).toBe(0);
    expect(fake.started).toHaveLength(3);
    const toLead = fake.sent.find((s) => s.paneId === pane.id)?.text ?? '';
    expect(toLead.startsWith('Organize as OS\n\n(Quadro) This team was created from a saved template')).toBe(true);
    expect(toLead).toContain(`pane ${workers[0]?.number} — Revisor`);
    expect(fake.sent.find((s) => s.paneId === workers[0]?.id)?.text).toBe('Revise tudo');
    // Saving the new team again keeps only the user's briefing.
    store.transcript.append(pane.id, [{ kind: 'user', text: toLead }]);
    expect(templateFromTeam(store, pane.id, 'x').lead.briefing).toBe('Organize as OS');
  });

  it('keeps the context profile of the lead and workers when saved and recreated, and when duplicated', async () => {
    const { store, deps, a, b, lead } = setup();
    store.panes.update(lead.id, { config: { ...lead.config, context: 'lean' } });
    const rev = store.panes.listVisible(a.id).find((p) => p.title === 'Revisor') as AgentPane;
    store.panes.update(rev.id, { config: { ...rev.config, context: 'full' } });

    const t = saveTemplate(store, lead.id, 'ctx');
    expect(t.lead.context).toBe('lean');
    expect(t.workers.map((w) => w.context)).toEqual(['full', undefined]);

    const { pane } = await createFromTemplate(deps, b.id, t.id);
    expect(pane.config.context).toBe('lean');
    const made = store.panes.listVisible(b.id).filter((p) => p.ownerPaneId === pane.id) as AgentPane[];
    expect(made.map((w) => w.config.context)).toEqual(['full', undefined]);

    const copy = await duplicateTeam(deps, lead.id);
    expect(copy.config.context).toBe('lean');
    const copied = store.panes.listVisible(a.id).filter((p) => p.ownerPaneId === copy.id) as AgentPane[];
    expect(copied.map((w) => w.config.context)).toEqual(['full', undefined]);
  });

  it('carries the team rules (correction cap) into the template and onto the new team', async () => {
    const { store, deps, b, lead } = setup();
    const applied: [string, unknown][] = [];
    expect(saveTemplate(store, lead.id, 'sem').rules).toBeUndefined();
    store.settings.set(`team.rules.${lead.id}`, { retryCap: 2 });
    const t = saveTemplate(store, lead.id, 'com');
    expect(t.rules).toEqual({ retryCap: 2 });
    const { pane } = await createFromTemplate({ ...deps, setTeamRules: (id, r) => applied.push([id, r]) }, b.id, t.id);
    expect(applied).toEqual([[pane.id, { retryCap: 2 }]]);
  });

  it('falls back to the CLI default when a saved model is gone, with a warning', async () => {
    const { store, deps, b, lead } = setup();
    const t = saveTemplate(store, lead.id, 'T');
    const stored = listTemplates(store.settings).map((x) => ({ ...x, lead: { ...x.lead, model: 'old-model' } }));
    store.settings.set('team.templates', stored);
    const { pane, warnings } = await createFromTemplate(deps, b.id, t.id);
    expect(pane.config.model).toBeUndefined();
    expect(warnings).toEqual(['Líder OS: o modelo "old-model" não existe mais no claude; usando o modelo padrão']);
  });

  it('reports workers whose CLI did not start', async () => {
    const { store, fake, deps, b, lead } = setup();
    const t = saveTemplate(store, lead.id, 'T');
    fake.failAgent = 'antigravity';
    const { warnings } = await createFromTemplate(deps, b.id, t.id);
    expect(warnings).toEqual(['1 worker(s) não puderam ser abertos']);
  });

  it(`keeps at most ${TEAM_TEMPLATES_MAX} templates and refuses duplicate names`, () => {
    const { store, lead } = setup();
    for (let i = 0; i < TEAM_TEMPLATES_MAX; i++) saveTemplate(store, lead.id, `T${i}`);
    expect(() => saveTemplate(store, lead.id, 'mais um')).toThrow(/limite de 50/);
    deleteTemplate(store.settings, listTemplates(store.settings)[0]?.id ?? '');
    expect(() => saveTemplate(store, lead.id, 't1')).toThrow(/já existe/);
    expect(saveTemplate(store, lead.id, 'mais um').name).toBe('mais um');
  });

  it('renames and deletes', () => {
    const { store, lead } = setup();
    const t = saveTemplate(store, lead.id, 'A');
    saveTemplate(store, lead.id, 'B');
    expect(renameTemplate(store.settings, t.id, 'C').name).toBe('C');
    expect(() => renameTemplate(store.settings, t.id, 'b')).toThrow(/já existe/);
    expect(() => renameTemplate(store.settings, t.id, '   ')).toThrow(TeamTemplateError);
    deleteTemplate(store.settings, t.id);
    expect(listTemplates(store.settings).map((x) => x.name)).toEqual(['B']);
    expect(() => deleteTemplate(store.settings, t.id)).toThrow(/não encontrado/);
  });

  it('only saves team leads', () => {
    const { store, a } = setup();
    const solo = store.panes.create({ projectId: a.id, kind: 'agent', title: 'S', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'solo', permissionMode: 'auto' } });
    expect(() => saveTemplate(store, solo.id, 'x')).toThrow(/não é um líder/);
    expect(() => saveTemplate(store, 'nope', 'x')).toThrow(/não encontrado/);
  });
});
