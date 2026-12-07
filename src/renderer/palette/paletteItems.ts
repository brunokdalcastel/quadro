import type { SavedPrompt } from '../../shared/prompts.js';
import type { TeamTemplate } from '../../shared/teamTemplates.js';
import type { AgentId, Pane, Project } from '../../shared/types.js';
import { visiblePanes } from '../state/visible.js';
import type { PaletteItem } from './fuzzy.js';

const AGENT: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** What the palette items do when picked (the store, in the app; spies, in the tests). */
export interface PaletteActions {
  focusPane(projectId: string, paneId: string): void;
  showPanes(projectId: string, paneIds: string[]): void;
  setActive(projectId: string): void;
  newAgent(): void;
  newTeam(): void;
  newTerminal(): void;
  newNote(): void;
  openSearch(): void;
  /** Shows the project timeline in the left bar. */
  openTimeline(): void;
  openPrompts(): void;
  openSettings(): void;
  /** Puts a saved prompt in the message box of the focused agent. */
  insertPrompt(body: string): void;
  /** Opens a saved team template in the active project. */
  newTeamFromTemplate(templateId: string): void;
  /** Exports the focused agent's conversation to Markdown. */
  exportFocused(): void;
}

export interface PaletteInput {
  projects: readonly Project[];
  activeProjectId: string | undefined;
  /** Panes of the active project. */
  panes: readonly Pane[];
  prompts: readonly SavedPrompt[];
  /** The focused pane is an agent (a saved prompt can go into its message box). */
  agentFocused: boolean;
  /** Saved team templates ("Novo time: <nome>"). */
  templates?: readonly TeamTemplate[];
}

function paneDetail(p: Pane): string {
  switch (p.kind) {
    case 'agent': {
      const role = p.config.role === 'master' ? 'líder de time' : p.config.role === 'worker' ? 'worker' : 'agente';
      return `${role} · ${AGENT[p.config.agent]}${p.config.model ? ` · ${p.config.model}` : ''}`;
    }
    case 'terminal':
      return 'terminal';
    case 'note':
      return 'nota';
    case 'label':
      return 'título';
  }
}

/**
 * Everything the palette can jump to or do: the visible panes of the active project (`#n título`), its teams,
 * the open projects, the saved prompts and the actions. Hidden panes (the coordinator) and canvas titles are left out.
 */
export function buildPaletteItems(input: PaletteInput, act: PaletteActions): PaletteItem[] {
  const out: PaletteItem[] = [];
  const pid = input.activeProjectId;
  const panes = visiblePanes(input.panes).filter((p) => p.kind !== 'label');

  if (pid) {
    for (const p of [...panes].sort((a, b) => a.number - b.number)) {
      out.push({ id: `pane:${p.id}`, kind: 'pane', label: `#${p.number} ${p.title}`, detail: paneDetail(p), number: p.number, run: () => act.focusPane(pid, p.id) });
    }
    for (const lead of panes.filter((p) => p.kind === 'agent' && p.config.role === 'master')) {
      const members = panes.filter((p) => p.ownerPaneId === lead.id);
      out.push({
        id: `team:${lead.id}`,
        kind: 'team',
        label: `Time: ${lead.title}`,
        detail: `#${lead.number} · ${members.length} ${members.length === 1 ? 'membro' : 'membros'}`,
        run: () => act.showPanes(pid, [lead.id, ...members.map((m) => m.id)]),
      });
    }
  }

  for (const p of input.projects) {
    if (p.id === pid) continue;
    out.push({ id: `project:${p.id}`, kind: 'project', label: `Projeto: ${p.name}`, detail: p.path, run: () => act.setActive(p.id) });
  }

  if (input.agentFocused) {
    for (const p of input.prompts) {
      out.push({ id: `prompt:${p.id}`, kind: 'prompt', label: `Prompt: ${p.title}`, detail: 'inserir no agente em foco', run: () => act.insertPrompt(p.body) });
    }
  }

  if (pid) {
    out.push(
      { id: 'action:new-agent', kind: 'action', label: 'Novo agente', run: act.newAgent },
      { id: 'action:new-team', kind: 'action', label: 'Novo time (líder)', run: act.newTeam },
      { id: 'action:new-terminal', kind: 'action', label: 'Novo terminal', run: act.newTerminal },
      { id: 'action:new-note', kind: 'action', label: 'Nova nota', run: act.newNote },
      { id: 'action:search', kind: 'action', label: 'Buscar no projeto', hint: 'Ctrl+Shift+F', run: act.openSearch },
      { id: 'action:timeline', kind: 'action', label: 'Linha do tempo', detail: 'eventos do projeto', run: act.openTimeline },
    );
    for (const t of input.templates ?? []) {
      const n = t.workers.length + 1;
      out.push({ id: `template:${t.id}`, kind: 'action', label: `Novo time: ${t.name}`, detail: `modelo · ${n} ${n === 1 ? 'agente' : 'agentes'}`, run: () => act.newTeamFromTemplate(t.id) });
    }
    if (input.agentFocused) out.push({ id: 'action:export', kind: 'action', label: 'Exportar conversa (Markdown)', run: act.exportFocused });
  }
  out.push(
    { id: 'action:prompts', kind: 'action', label: 'Prompts salvos', run: act.openPrompts },
    { id: 'action:settings', kind: 'action', label: 'Configurações', hint: 'Ctrl+,', run: act.openSettings },
  );
  return out;
}
