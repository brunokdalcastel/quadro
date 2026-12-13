import type { SettingsSectionId } from '../settings/sections.js';
import { create } from 'zustand';
import type { UsageEntry } from '../../shared/usage.js';
import type { TeamTemplate } from '../../shared/teamTemplates.js';
import type { NoticeMethod } from '../../shared/protocol.js';
import type { AgentStatus, CreatePane, Group, Pane, Project, Rect, Viewport } from '../../shared/types.js';
import { DEFAULT_VIEWPORT } from '../../shared/types.js';
import { arrangeGrid } from '../canvas/arrange.js';
import { centerOn, fitToRects } from '../canvas/viewport.js';
import { daemon, type ConnectionState } from '../daemon/client.js';
import { clearUnread, nextUnread } from '../sidebar/explorerModel.js';

/** A transcript item to bring into view (global search): by `seq`, or else the newest row with all `terms`. */
/** A button a notice carries (the daemon's `notify` action). */
export type NoticeAction = { label: string; method: NoticeMethod; paneId: string };

export interface RevealRequest {
  paneId: string;
  seq?: number;
  terms?: string[];
  nonce: number;
}

export type TemplateDialog = { mode: 'save'; leadPaneId: string; name: string } | { mode: 'rename'; templateId: string; name: string };

/** Guided team wizard (0.10, G2): a new team, the charter of a running lead or of a template; `step` opens it on a pillar's step. */
export type TeamWizardOpen =
  | { mode: 'new'; projectId: string }
  | { mode: 'edit'; projectId: string; paneId: string; step?: number }
  | { mode: 'template'; projectId: string; templateId: string; step?: number };

export type ContextMenu = { x: number; y: number; world: { x: number; y: number } } | null;

interface State {
  connection: ConnectionState;
  loaded: boolean;
  projects: Project[];
  activeProjectId: string | undefined;
  panes: Record<string, Pane[]>;
  groups: Record<string, Group[]>;
  viewport: Record<string, Viewport>;
  /** Exit code of terminals that ended; absent = running or not started. */
  termExit: Record<string, number>;
  /** In-app messages from the master's `notify_user`. */
  notices: { id: number; text: string; action?: NoticeAction }[];
  /** An isolated agent with uncommitted changes the user is closing: asks what to do with its worktree. */
  worktreeClose: { paneId: string; path: string; branch: string } | null;
  /** Last time a master used a tool on a pane it owns, keyed `from>to` (drives the animated links). */
  linkActivity: Record<string, { at: number; action: string }>;
  /** Latest usage per CLI (quota for Claude/Codex, context for Antigravity). */
  usage: Partial<Record<UsageEntry['agent'], UsageEntry>>;
  clisOpen: boolean;
  /** Saved-prompts library dialog. */
  promptsOpen: boolean;
  /** Section shown by the settings dialog; null = closed. */
  settingsSection: SettingsSectionId | null;
  /** Live status of every agent pane (for the sidebar). */
  agentStatus: Record<string, AgentStatus>;
  /** Agent panes that finished a turn since they last had focus. */
  unread: Record<string, boolean>;
  /** Last status change per agent pane (ms), for the explorer's ordering. */
  activity: Record<string, number>;
  /** Hidden coordinator pane of each project, once it exists. */
  coordinatorIds: Record<string, string>;
  /** Coordinator bar visibility per project. */
  coordinatorOpen: Record<string, boolean>;
  sidebarOpen: boolean;
  /** What the left bar shows: the teams explorer or the project timeline. */
  sidebarTab: SidebarTab;
  windowMaximized: boolean;
  /** Agent pane whose CLI/model is being changed (dialog open). */
  switchPaneId: string | null;
  /** Pane shown over the whole visible canvas (visual only; Esc restores). */
  maximizedPaneId: string | null;
  /** Command palette (Ctrl+K / Ctrl+Shift+K) and project search (Ctrl+Shift+F). */
  paletteOpen: boolean;
  searchOpen: boolean;
  /** Pending "show this item" for an agent pane or the coordinator bar; the pane consumes it. */
  reveal: RevealRequest | null;
  /** Pending "put this text in the message box" (palette prompts); the agent pane consumes it. */
  draftRequest: { paneId: string; text: string; nonce: number } | null;
  /** Projects whose coordinator bar should open its past conversations (archived search hits); the bar clears it. */
  coordHistoryRequest: Record<string, boolean>;
  /** Saved team templates (C4). */
  templates: TeamTemplate[];
  /** Name prompt for saving a team as a template or renaming one; null = closed. */
  templateDialog: TemplateDialog | null;
  /** Guided team wizard; null = closed. */
  teamWizard: TeamWizardOpen | null;
  ui: { focusId: string | undefined; selection: string[]; menu: ContextMenu; picker: boolean; agentDialog: { x: number; y: number; team?: boolean } | null; error: string | undefined };

  init(): void;
  reload(): Promise<void>;
  openProject(path: string): Promise<void>;
  closeProject(id: string): Promise<void>;
  setActive(id: string): void;
  setViewport(projectId: string, vp: Viewport): void;
  createPane(input: CreatePane): Promise<Pane | undefined>;
  createTerminal(projectId: string, at: { x: number; y: number }): Promise<void>;
  patchRect(id: string, rect: Rect): void;
  renamePane(id: string, title: string): void;
  /** Closes a pane; an isolated agent with uncommitted changes asks first (see `worktreeClose`). */
  deletePane(id: string, worktree?: 'force' | 'keep'): Promise<void>;
  setWorktreeClose(v: { paneId: string; path: string; branch: string } | null): void;
  pushNotice(text: string, action?: NoticeAction): void;
  createGroup(projectId: string, paneIds: string[]): Promise<void>;
  moveGroup(id: string, dx: number, dy: number): void;
  renameGroup(id: string, title: string): void;
  deleteGroup(id: string): Promise<void>;
  arrange(projectId: string): void;
  focus(id: string | undefined): void;
  /** Switches to the pane's project, centres it and focuses it. */
  focusPane(projectId: string, paneId: string): void;
  /** Activates the project, selects the panes and frames them (coordinator `focus_panes`). */
  showPanes(projectId: string, paneIds: string[]): void;
  dismissNotice(id: number): void;
  toggleSelect(id: string): void;
  clearSelection(): void;
  setMenu(menu: ContextMenu): void;
  setPicker(open: boolean): void;
  setAgentDialog(at: { x: number; y: number; team?: boolean } | null): void;
  setClisOpen(open: boolean): void;
  setPromptsOpen(open: boolean): void;
  /** Opens the settings dialog on `section` (default: the first one), or closes it with null. */
  setSettingsSection(section: SettingsSectionId | null): void;
  setSidebarOpen(open: boolean): void;
  setSidebarTab(tab: SidebarTab): void;
  /** Shows/hides the project's coordinator bar (creates the coordinator on first open). */
  setCoordinatorOpen(projectId: string, open: boolean): void;
  setSwitchPaneId(id: string | null): void;
  setMaximizedPaneId(id: string | null): void;
  refreshUsage(): Promise<void>;
  setError(msg: string | undefined): void;
  setPaletteOpen(open: boolean): void;
  setSearchOpen(open: boolean): void;
  /** Asks `paneId` to load and scroll to an item (search results). */
  revealItem(paneId: string, target: { seq?: number; terms?: string[] }): void;
  clearReveal(nonce: number): void;
  insertDraft(paneId: string, text: string): void;
  clearDraftRequest(nonce: number): void;
  openCoordinatorHistory(projectId: string): void;
  clearCoordinatorHistoryRequest(projectId: string): void;
  /** Exports an agent pane's whole conversation to a Markdown file chosen in "Salvar como". */
  exportConversation(paneId: string): Promise<void>;
  setTemplateDialog(v: TemplateDialog | null): void;
  setTeamWizard(v: TeamWizardOpen | null): void;
  /** Opens a saved team in the project and focuses its lead. */
  createFromTemplate(projectId: string, templateId: string): Promise<void>;
  deleteTemplate(id: string): Promise<void>;
}

let initialized = false;
let noticeSeq = 0;
let requestSeq = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Runs `fn` after `ms` of quiet for `key`. */
function debounce(key: string, ms: number, fn: () => void): void {
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      fn();
    }, ms),
  );
}

function upsert<T extends { id: string }>(list: T[] | undefined, item: T): T[] {
  const l = list ?? [];
  return l.some((x) => x.id === item.id) ? l.map((x) => (x.id === item.id ? item : x)) : [...l, item];
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem('quadro.sidebar') !== '0';
  } catch {
    return true;
  }
}

export type SidebarTab = 'teams' | 'timeline';

function readSidebarTab(): SidebarTab {
  try {
    return localStorage.getItem('quadro.sidebarTab') === 'timeline' ? 'timeline' : 'teams';
  } catch {
    return 'teams';
  }
}

function coordinatorBarOpen(s: Pick<State, 'coordinatorIds' | 'coordinatorOpen'>, paneId: string): boolean {
  return Object.entries(s.coordinatorIds).some(([projectId, id]) => id === paneId && s.coordinatorOpen[projectId] === true);
}

function readCoordinatorOpen(): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem('quadro.coordinatorOpen') ?? '{}');
    return v !== null && typeof v === 'object' ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** Size of the canvas area (the window minus the tab bar and the sidebar). */
function stageSize(): { w: number; h: number } {
  const el = document.querySelector('.stage');
  return el ? { w: el.clientWidth, h: el.clientHeight } : { w: window.innerWidth, h: window.innerHeight - 40 };
}

export const useStore = create<State>((set, get) => {
  const mapPanes = (projectId: string, fn: (p: Pane[]) => Pane[]) =>
    set((s) => ({ panes: { ...s.panes, [projectId]: fn(s.panes[projectId] ?? []) } }));

  return {
    connection: 'connecting',
    loaded: false,
    projects: [],
    activeProjectId: undefined,
    panes: {},
    groups: {},
    viewport: {},
    termExit: {},
    notices: [],
    worktreeClose: null,
    linkActivity: {},
    usage: {},
    clisOpen: false,
    promptsOpen: false,
    settingsSection: null,
    agentStatus: {},
    unread: {},
    activity: {},
    coordinatorIds: {},
    coordinatorOpen: readCoordinatorOpen(),
    sidebarOpen: readSidebarOpen(),
    sidebarTab: readSidebarTab(),
    windowMaximized: false,
    switchPaneId: null,
    maximizedPaneId: null,
    paletteOpen: false,
    searchOpen: false,
    reveal: null,
    draftRequest: null,
    coordHistoryRequest: {},
    templates: [],
    templateDialog: null,
    teamWizard: null,
    ui: { focusId: undefined, selection: [], menu: null, picker: false, agentDialog: null, error: undefined },

    init() {
      if (initialized) return; // React StrictMode runs effects twice in dev
      initialized = true;
      daemon.listen();
      daemon.onState((connection) => {
        set({ connection });
        if (connection === 'connected') void get().reload();
      });
      daemon.on('pane.created', (p) => {
        mapPanes(p.projectId, (l) => upsert(l, p));
        // A coordinator made elsewhere (another window, the daemon, a new conversation) is the project's coordinator now.
        if (p.kind === 'agent' && p.config.role === 'coordinator') set((s) => ({ coordinatorIds: { ...s.coordinatorIds, [p.projectId]: p.id } }));
      });
      daemon.on('pane.updated', (p) => {
        // Keep the optimistic rect while a local move/resize is still being persisted.
        const keepLocal = timers.has(`rect:${p.id}`);
        mapPanes(p.projectId, (l) => upsert(l, keepLocal ? ({ ...p, rect: l.find((x) => x.id === p.id)?.rect ?? p.rect } as Pane) : p));
      });
      daemon.on('pane.deleted', ({ id, projectId }) => {
        mapPanes(projectId, (l) => l.filter((x) => x.id !== id));
        set((s) => ({ ui: { ...s.ui, selection: s.ui.selection.filter((x) => x !== id) } }));
      });
      daemon.on('group.created', (g) => set((s) => ({ groups: { ...s.groups, [g.projectId]: upsert(s.groups[g.projectId], g) } })));
      daemon.on('group.updated', (g) => set((s) => ({ groups: { ...s.groups, [g.projectId]: upsert(s.groups[g.projectId], g) } })));
      daemon.on('group.deleted', ({ id, projectId }) =>
        set((s) => ({ groups: { ...s.groups, [projectId]: (s.groups[projectId] ?? []).filter((g) => g.id !== id) } })),
      );
      daemon.on('project.updated', (p) =>
        set((s) => {
          const open = p.isOpen ? upsert(s.projects, p) : s.projects.filter((x) => x.id !== p.id);
          const active = s.activeProjectId === p.id && !p.isOpen ? open[0]?.id : (s.activeProjectId ?? open[0]?.id);
          return { projects: open, activeProjectId: active };
        }),
      );
      daemon.on('agent.event', ({ paneId, event }) => {
        if (event.type !== 'status') return;
        set((s) => ({
          agentStatus: { ...s.agentStatus, [paneId]: event.status },
          // A coordinator whose bar is open is being read right now.
          unread: coordinatorBarOpen(s, paneId) ? s.unread : nextUnread(s.unread, paneId, s.agentStatus[paneId], event.status, s.ui.focusId),
          activity: s.agentStatus[paneId] === event.status ? s.activity : { ...s.activity, [paneId]: Date.now() },
        }));
      });
      daemon.on('usage.update', (e) => set((s) => ({ usage: { ...s.usage, [e.agent]: e } })));
      daemon.on('link.activity', ({ from, to, action }) =>
        set((s) => ({ linkActivity: { ...s.linkActivity, [`${from}>${to}`]: { at: Date.now(), action } } })),
      );
      daemon.on('notify', ({ message, action }) => get().pushNotice(message, action));
      daemon.on('team.templates', (templates) => set({ templates }));
      daemon.on('pane.focus', ({ projectId, paneIds }) => get().showPanes(projectId, paneIds));
      daemon.onUi((m) => {
        if (m.op === 'focusPane' && m.paneId && m.projectId) get().focusPane(m.projectId, m.paneId);
        else if (m.op === 'window-state') set({ windowMaximized: m['maximized'] === true });
      });
      daemon.on('term.exit', ({ paneId, code }) => set((s) => ({ termExit: { ...s.termExit, [paneId]: code } })));
    },

    async reload() {
      try {
        const projects = await daemon.call('projects.list', {});
        const usageList = await daemon.call('usage.get', {}).catch(() => []);
        void daemon.call('team.listTemplates', {}).then((templates) => set({ templates }), () => undefined);
        const panes: Record<string, Pane[]> = {};
        const groups: Record<string, Group[]> = {};
        const viewport: Record<string, Viewport> = {};
        await Promise.all(
          projects.map(async (p) => {
            [panes[p.id], groups[p.id]] = await Promise.all([daemon.call('panes.list', { projectId: p.id }), daemon.call('groups.list', { projectId: p.id })]);
            viewport[p.id] = p.viewport;
          }),
        );
        const coordPairs = await Promise.all(
          projects.map(async (p) => [p.id, (await daemon.call('coordinator.find', { projectId: p.id }).catch(() => undefined))?.paneId] as const),
        );
        const coordinatorIds = Object.fromEntries(coordPairs.filter((x): x is readonly [string, string] => typeof x[1] === 'string'));
        const statusPairs = await Promise.all(
          [...Object.values(panes).flat(), ...Object.values(coordinatorIds).map((id) => ({ id, kind: 'agent' as const }))]
            .filter((p) => p.kind === 'agent')
            .map(async (p) => [p.id, (await daemon.call('agent.transcript', { paneId: p.id, limit: 1 }).catch(() => undefined))?.status] as const),
        );
        const agentStatus = Object.fromEntries(statusPairs.filter((x): x is readonly [string, AgentStatus] => x[1] !== undefined));
        set((s) => ({
          agentStatus: { ...s.agentStatus, ...agentStatus },
          coordinatorIds: { ...s.coordinatorIds, ...coordinatorIds },
          loaded: true,
          usage: Object.fromEntries(usageList.map((e) => [e.agent, e])),
          projects,
          panes,
          groups,
          viewport: { ...viewport, ...Object.fromEntries(Object.entries(s.viewport).filter(([id]) => timers.has(`vp:${id}`))) },
          termExit: {},
          activeProjectId: projects.some((p) => p.id === s.activeProjectId) ? s.activeProjectId : projects[0]?.id,
        }));
      } catch (e) {
        get().setError(errMsg(e));
      }
    },

    async openProject(path) {
      try {
        const p = await daemon.call('projects.open', { path });
        const [panes, groups] = await Promise.all([daemon.call('panes.list', { projectId: p.id }), daemon.call('groups.list', { projectId: p.id })]);
        set((s) => ({
          projects: upsert(s.projects, p),
          panes: { ...s.panes, [p.id]: panes },
          groups: { ...s.groups, [p.id]: groups },
          viewport: { ...s.viewport, [p.id]: p.viewport },
          activeProjectId: p.id,
          ui: { ...s.ui, picker: false },
        }));
      } catch (e) {
        get().setError(errMsg(e));
      }
    },

    async closeProject(id) {
      try {
        await daemon.call('projects.close', { id });
      } catch (e) {
        get().setError(errMsg(e));
      }
    },

    setActive(id) {
      set({ activeProjectId: id });
    },

    setViewport(projectId, vp) {
      set((s) => ({ viewport: { ...s.viewport, [projectId]: vp } }));
      debounce(`vp:${projectId}`, 300, () => void daemon.call('projects.setViewport', { id: projectId, viewport: vp }).catch(() => undefined));
    },

    async createPane(input) {
      try {
        const pane = await daemon.call('panes.create', input);
        mapPanes(pane.projectId, (l) => upsert(l, pane));
        set((s) => ({ ui: { ...s.ui, focusId: pane.id } }));
        return pane;
      } catch (e) {
        get().setError(errMsg(e));
        return undefined;
      }
    },

    async createTerminal(projectId, at) {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return;
      let shell = 'powershell';
      try {
        shell = (await daemon.call('shells.list', {}))[0]?.id ?? shell;
      } catch {
        /* keep default */
      }
      await get().createPane({
        projectId,
        kind: 'terminal',
        rect: { x: at.x, y: at.y, w: 640, h: 380 },
        config: { shell, cwd: project.path },
      });
    },

    patchRect(id, rect) {
      let projectId: string | undefined;
      set((s) => {
        const panes = { ...s.panes };
        for (const [pid, list] of Object.entries(panes)) {
          if (list.some((p) => p.id === id)) {
            projectId = pid;
            panes[pid] = list.map((p) => (p.id === id ? ({ ...p, rect } as Pane) : p));
          }
        }
        return { panes };
      });
      if (projectId) debounce(`rect:${id}`, 300, () => void daemon.call('panes.update', { id, patch: { rect } }).catch((e) => get().setError(errMsg(e))));
    },

    renamePane(id, title) {
      const t = title.trim();
      if (t === '') return;
      void daemon.call('panes.update', { id, patch: { title: t } }).catch((e) => get().setError(errMsg(e)));
    },

    async deletePane(id, worktree) {
      try {
        if (worktree === undefined) {
          const st = await daemon.call('git.worktreeStatus', { paneId: id });
          if (st?.dirty) {
            set({ worktreeClose: { paneId: id, path: st.path, branch: st.branch } });
            return;
          }
        }
        const r = await daemon.call('panes.delete', { id, ...(worktree && { worktree }) });
        if (r.kept) get().pushNotice(`A worktree ficou em ${r.kept.path} (branch ${r.kept.branch}).${r.error ? ` Erro: ${r.error}` : ''}`);
      } catch (e) {
        get().setError(errMsg(e));
      }
    },

    setWorktreeClose(v) {
      set({ worktreeClose: v });
    },

    pushNotice(text, action) {
      const id = ++noticeSeq;
      set((s) => ({ notices: [...s.notices.slice(-3), { id, text, ...(action && { action }) }] }));
      // A notice with a button waits for the user longer.
      setTimeout(() => get().dismissNotice(id), action ? 60_000 : 15_000);
    },

    async createGroup(projectId, paneIds) {
      const members = (get().panes[projectId] ?? []).filter((p) => paneIds.includes(p.id));
      if (members.length === 0) return;
      const pad = 24;
      const x1 = Math.min(...members.map((p) => p.rect.x)) - pad;
      const y1 = Math.min(...members.map((p) => p.rect.y)) - pad - 28;
      const x2 = Math.max(...members.map((p) => p.rect.x + p.rect.w)) + pad;
      const y2 = Math.max(...members.map((p) => p.rect.y + p.rect.h)) + pad;
      try {
        const g = await daemon.call('groups.create', { projectId, title: 'Grupo', rect: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } });
        await Promise.all(members.map((m) => daemon.call('panes.update', { id: m.id, patch: { groupId: g.id } })));
        get().clearSelection();
      } catch (e) {
        get().setError(errMsg(e));
      }
    },

    moveGroup(id, dx, dy) {
      const all = Object.entries(get().groups);
      for (const [pid, list] of all) {
        const g = list.find((x) => x.id === id);
        if (!g) continue;
        const rect = { ...g.rect, x: g.rect.x + dx, y: g.rect.y + dy };
        set((s) => ({ groups: { ...s.groups, [pid]: (s.groups[pid] ?? []).map((x) => (x.id === id ? { ...x, rect } : x)) } }));
        debounce(`grp:${id}`, 300, () => void daemon.call('groups.update', { id, rect }).catch(() => undefined));
        for (const p of get().panes[pid] ?? []) {
          if (p.groupId === id) get().patchRect(p.id, { ...p.rect, x: p.rect.x + dx, y: p.rect.y + dy });
        }
      }
    },

    renameGroup(id, title) {
      const t = title.trim();
      if (t !== '') void daemon.call('groups.update', { id, title: t }).catch((e) => get().setError(errMsg(e)));
    },

    async deleteGroup(id) {
      try {
        await daemon.call('groups.delete', { id });
      } catch (e) {
        get().setError(errMsg(e));
      }
    },

    arrange(projectId) {
      const list = (get().panes[projectId] ?? []).filter((p) => p.kind !== 'label' && !p.hidden);
      if (list.length === 0) return;
      const origin = { x: Math.min(...list.map((p) => p.rect.x)), y: Math.min(...list.map((p) => p.rect.y)) };
      const rects = arrangeGrid(
        list.map((p) => p.rect),
        origin,
        24,
      );
      list.forEach((p, i) => {
        const r = rects[i];
        if (r) get().patchRect(p.id, r);
      });
    },

    focusPane(projectId, paneId) {
      const pane = (get().panes[projectId] ?? []).find((p) => p.id === paneId);
      set((s) => ({
        activeProjectId: s.projects.some((p) => p.id === projectId) ? projectId : s.activeProjectId,
        unread: clearUnread(s.unread, paneId),
        ui: { ...s.ui, focusId: paneId },
      }));
      if (!pane) return;
      const cur = get().viewport[projectId] ?? DEFAULT_VIEWPORT;
      get().setViewport(projectId, centerOn(pane.rect, cur, stageSize()));
    },
    showPanes(projectId, paneIds) {
      const found = (get().panes[projectId] ?? []).filter((p) => paneIds.includes(p.id) && !p.hidden);
      if (found.length === 0) return;
      set((s) => ({
        activeProjectId: s.projects.some((p) => p.id === projectId) ? projectId : s.activeProjectId,
        unread: clearUnread(s.unread, found[0]?.id),
        ui: { ...s.ui, focusId: found[0]?.id, selection: found.length > 1 ? found.map((p) => p.id) : [] },
      }));
      const v = fitToRects(found.map((p) => p.rect), stageSize());
      if (v) get().setViewport(projectId, v);
    },
    dismissNotice(id) {
      set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
    },
    focus(id) {
      set((s) => ({ unread: clearUnread(s.unread, id), ui: { ...s.ui, focusId: id } }));
    },
    toggleSelect(id) {
      set((s) => ({ ui: { ...s.ui, selection: s.ui.selection.includes(id) ? s.ui.selection.filter((x) => x !== id) : [...s.ui.selection, id] } }));
    },
    clearSelection() {
      set((s) => ({ ui: { ...s.ui, selection: [] } }));
    },
    setMenu(menu) {
      set((s) => ({ ui: { ...s.ui, menu } }));
    },
    setPicker(open) {
      set((s) => ({ ui: { ...s.ui, picker: open } }));
    },
    setSidebarOpen(open) {
      set({ sidebarOpen: open });
      try {
        localStorage.setItem('quadro.sidebar', open ? '1' : '0');
      } catch {
        /* storage unavailable */
      }
    },
    setSidebarTab(tab) {
      set({ sidebarTab: tab });
      try {
        localStorage.setItem('quadro.sidebarTab', tab);
      } catch {
        /* storage unavailable */
      }
    },
    setCoordinatorOpen(projectId, open) {
      set((s) => ({
        coordinatorOpen: { ...s.coordinatorOpen, [projectId]: open },
        unread: open ? clearUnread(s.unread, s.coordinatorIds[projectId]) : s.unread,
      }));
      try {
        localStorage.setItem('quadro.coordinatorOpen', JSON.stringify(get().coordinatorOpen));
      } catch {
        /* storage unavailable */
      }
      if (!open || get().coordinatorIds[projectId]) return;
      void daemon
        .call('coordinator.ensure', { projectId })
        .then(({ paneId }) => set((s) => ({ coordinatorIds: { ...s.coordinatorIds, [projectId]: paneId } })))
        .catch((e: unknown) => get().setError(errMsg(e)));
    },
    setMaximizedPaneId(id) {
      set({ maximizedPaneId: id });
    },
    setSwitchPaneId(id) {
      set({ switchPaneId: id });
    },
    setClisOpen(open) {
      set({ clisOpen: open });
    },
    setPromptsOpen(open) {
      set({ promptsOpen: open });
    },
    setSettingsSection(section) {
      set({ settingsSection: section });
    },
    async refreshUsage() {
      try {
        const list = await daemon.call('usage.refresh', {});
        set({ usage: Object.fromEntries(list.map((e) => [e.agent, e])) });
      } catch {
        /* the daemon may be restarting */
      }
    },
    setAgentDialog(at) {
      set((s) => ({ ui: { ...s.ui, agentDialog: at } }));
    },
    setError(msg) {
      set((s) => ({ ui: { ...s.ui, error: msg } }));
    },
    setPaletteOpen(open) {
      set(open ? { paletteOpen: true, searchOpen: false } : { paletteOpen: false });
    },
    setSearchOpen(open) {
      set(open ? { searchOpen: true, paletteOpen: false } : { searchOpen: false });
    },
    revealItem(paneId, target) {
      set({ reveal: { paneId, ...target, nonce: ++requestSeq } });
    },
    clearReveal(nonce) {
      if (get().reveal?.nonce === nonce) set({ reveal: null });
    },
    insertDraft(paneId, text) {
      set({ draftRequest: { paneId, text, nonce: ++requestSeq } });
    },
    clearDraftRequest(nonce) {
      if (get().draftRequest?.nonce === nonce) set({ draftRequest: null });
    },
    openCoordinatorHistory(projectId) {
      get().setCoordinatorOpen(projectId, true);
      set((s) => ({ coordHistoryRequest: { ...s.coordHistoryRequest, [projectId]: true } }));
    },
    clearCoordinatorHistoryRequest(projectId) {
      set((s) => ({ coordHistoryRequest: { ...s.coordHistoryRequest, [projectId]: false } }));
    },
    async exportConversation(paneId) {
      try {
        const { markdown, defaultName } = await daemon.call('agent.exportMarkdown', { paneId });
        const path = await daemon.saveTextFile(defaultName, markdown);
        if (path) get().pushNotice(`Exportado para ${path}`);
      } catch (e) {
        get().setError(errMsg(e));
      }
    },
    setTemplateDialog(v) {
      set({ templateDialog: v });
    },
    setTeamWizard(v) {
      set({ teamWizard: v });
    },
    async createFromTemplate(projectId, templateId) {
      try {
        const { pane, warnings } = await daemon.call('team.createFromTemplate', { projectId, templateId });
        get().focusPane(projectId, pane.id);
        for (const w of warnings) get().pushNotice(w);
      } catch (e) {
        get().setError(errMsg(e));
      }
    },
    async deleteTemplate(id) {
      try {
        await daemon.call('team.deleteTemplate', { id });
      } catch (e) {
        get().setError(errMsg(e));
      }
    },
  };
});

export { DEFAULT_VIEWPORT };
