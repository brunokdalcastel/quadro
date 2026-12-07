import { useEffect, useMemo, useRef, useState } from 'react';
import type { SavedPrompt } from '../../shared/prompts.js';
import { DEFAULT_VIEWPORT } from '../../shared/types.js';
import { screenToWorld } from '../canvas/viewport.js';
import { Icon } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { pushRecent, rankItems, type PaletteItem } from './fuzzy.js';
import { buildPaletteItems, type PaletteActions } from './paletteItems.js';

const RECENT_KEY = 'quadro.palette.recent';
const KIND_LABEL: Record<PaletteItem['kind'], string> = { pane: 'painel', team: 'time', project: 'projeto', prompt: 'prompt', action: 'ação' };

function readRecents(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}

function saveRecents(list: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable */
  }
}

/** Middle of the visible canvas, in world coordinates (where the palette's "Novo …" actions put things). */
function viewCenter(projectId: string): { x: number; y: number } {
  const vp = useStore.getState().viewport[projectId] ?? DEFAULT_VIEWPORT;
  const el = document.querySelector('.stage');
  const w = el?.clientWidth ?? window.innerWidth;
  const h = el?.clientHeight ?? window.innerHeight;
  const c = screenToWorld(vp, { x: w / 2, y: h / 2 });
  return { x: Math.round(c.x - 240), y: Math.round(c.y - 180) };
}

function storeActions(): PaletteActions {
  const s = useStore.getState;
  const pid = (): string | undefined => s().activeProjectId;
  return {
    focusPane: (projectId, paneId) => s().focusPane(projectId, paneId),
    showPanes: (projectId, ids) => s().showPanes(projectId, ids),
    setActive: (projectId) => s().setActive(projectId),
    newAgent: () => {
      const p = pid();
      if (p) s().setAgentDialog(viewCenter(p));
    },
    newTeam: () => {
      const p = pid();
      if (p) s().setAgentDialog({ ...viewCenter(p), team: true });
    },
    newTerminal: () => {
      const p = pid();
      if (p) void s().createTerminal(p, viewCenter(p));
    },
    newNote: () => {
      const p = pid();
      if (p) void s().createPane({ projectId: p, kind: 'note', rect: { ...viewCenter(p), w: 420, h: 320 }, config: {} });
    },
    openSearch: () => s().setSearchOpen(true),
    openTimeline: () => {
      s().setSidebarOpen(true);
      s().setSidebarTab('timeline');
    },
    openPrompts: () => s().setPromptsOpen(true),
    openSettings: () => s().setSettingsSection('updates'),
    insertPrompt: (body) => {
      const id = s().ui.focusId;
      if (id) s().insertDraft(id, body);
    },
    newTeamFromTemplate: (templateId) => {
      const p = pid();
      if (p) void s().createFromTemplate(p, templateId);
    },
    exportFocused: () => {
      const id = s().ui.focusId;
      if (id) void s().exportConversation(id);
    },
  };
}

/** Ctrl+K / Ctrl+Shift+K: jump to a pane, team or project, insert a saved prompt or run an action. */
export function CommandPalette() {
  const setOpen = useStore((s) => s.setPaletteOpen);
  const projects = useStore((s) => s.projects);
  const active = useStore((s) => s.activeProjectId);
  const panes = useStore((s) => (s.activeProjectId ? s.panes[s.activeProjectId] : undefined));
  const focusId = useStore((s) => s.ui.focusId);
  const templates = useStore((s) => s.templates);
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [recents] = useState(readRecents);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void daemon
      .call('prompts.list', {})
      .then(setPrompts)
      .catch(() => setPrompts([]));
  }, []);

  const agentFocused = (panes ?? []).some((p) => p.id === focusId && p.kind === 'agent');
  const items = useMemo(
    () => buildPaletteItems({ projects, activeProjectId: active, panes: panes ?? [], prompts, agentFocused, templates }, storeActions()),
    [projects, active, panes, prompts, agentFocused, templates],
  );
  const ranked = useMemo(() => rankItems(query, items, recents), [query, items, recents]);
  const current = Math.min(sel, Math.max(0, ranked.length - 1));

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const pick = (it: PaletteItem | undefined): void => {
    if (!it) return;
    saveRecents(pushRecent(readRecents(), it.id));
    setOpen(false);
    it.run();
  };

  return (
    <div className="modal-backdrop palette-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="palette" data-testid="palette" onPointerDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="search" size={14} />
          <input
            autoFocus
            data-testid="palette-input"
            value={query}
            placeholder="Painel (#n ou nome), time, projeto, prompt ou ação…"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={ranked.length > 0 ? `palette-opt-${current}` : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((current + 1) % Math.max(1, ranked.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((current - 1 + ranked.length) % Math.max(1, ranked.length));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                pick(ranked[current]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }
            }}
          />
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {ranked.length === 0 && <div className="palette-empty">Nada encontrado.</div>}
          {ranked.map((it, i) => (
            <div
              key={it.id}
              id={`palette-opt-${i}`}
              role="option"
              aria-selected={i === current}
              data-index={i}
              data-testid="palette-item"
              className={`palette-item${i === current ? ' sel' : ''}`}
              onPointerMove={() => i !== current && setSel(i)}
              onClick={() => pick(it)}
            >
              <span className="palette-kind">{KIND_LABEL[it.kind]}</span>
              <span className="palette-label">{it.label}</span>
              {it.detail && <span className="palette-detail">{it.detail}</span>}
              {it.hint && <kbd className="palette-hint">{it.hint}</kbd>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
