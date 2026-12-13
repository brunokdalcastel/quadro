import { useEffect } from 'react';
import { SwitchAgentDialog } from './sidebar/SwitchAgentDialog.js';
import { Explorer } from './sidebar/Explorer.js';
import { ClisPanel } from './tabs/ClisPanel.js';
import { PromptLibrary } from './tabs/PromptLibrary.js';
import { Canvas } from './canvas/Canvas.js';
import { ContextMenu } from './canvas/ContextMenu.js';
import { useStore } from './state/store.js';
import { daemon } from './daemon/client.js';
import { ProjectPicker } from './tabs/ProjectPicker.js';
import { NewAgentDialog } from './panes/agent/NewAgentDialog.js';
import { TeamWizard } from './team/TeamWizard.js';
import { WorktreeCloseDialog } from './panes/agent/WorktreeCloseDialog.js';
import { TemplateNameDialog } from './panes/agent/TemplateNameDialog.js';
import { TitleBar } from './titlebar/TitleBar.js';
import { CoordinatorPanel } from './coordinator/CoordinatorPanel.js';
import { SettingsModal } from './settings/SettingsModal.js';
import { isSettingsShortcut } from './settings/sections.js';
import { UpdateBanner, UpdateConfirm } from './settings/UpdateBanner.js';
import { useUpdates } from './settings/updateStore.js';
import { CommandPalette } from './palette/CommandPalette.js';
import { GlobalSearch } from './search/GlobalSearch.js';
import { paletteShortcut } from './palette/shortcuts.js';
import './theme.css';
import './styles.css';

export function App() {
  const init = useStore((s) => s.init);
  const active = useStore((s) => s.activeProjectId);
  const loaded = useStore((s) => s.loaded);
  const picker = useStore((s) => s.ui.picker);
  const error = useStore((s) => s.ui.error);
  const setError = useStore((s) => s.setError);
  const setPicker = useStore((s) => s.setPicker);
  const agentDialog = useStore((s) => s.ui.agentDialog);
  const teamWizard = useStore((s) => s.teamWizard);
  const setAgentDialog = useStore((s) => s.setAgentDialog);
  const notices = useStore((s) => s.notices);
  const dismissNotice = useStore((s) => s.dismissNotice);
  const clisOpen = useStore((s) => s.clisOpen);
  const promptsOpen = useStore((s) => s.promptsOpen);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const switchPaneId = useStore((s) => s.switchPaneId);
  const noProjects = useStore((s) => s.projects.length === 0);
  const coordOpen = useStore((s) => (active ? s.coordinatorOpen[active] === true : false));
  const settingsOpen = useStore((s) => s.settingsSection !== null);
  const paletteOpen = useStore((s) => s.paletteOpen);
  const searchOpen = useStore((s) => s.searchOpen);

  useEffect(() => {
    init();
  }, [init]);
  useEffect(() => useUpdates.getState().init(), []);

  // Ctrl+, toggles settings; capture phase so terminals and inputs don't swallow it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!isSettingsShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const { settingsSection, setSettingsSection } = useStore.getState();
      setSettingsSection(settingsSection === null ? 'updates' : null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Palette and project search; capture phase so a terminal never sees Ctrl+Shift+K/F (plain Ctrl+K stays its own).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const inTerminal = e.target instanceof Element && e.target.closest('.xterm') !== null;
      const which = paletteShortcut(e, inTerminal);
      if (!which) return;
      e.preventDefault();
      e.stopPropagation();
      const s = useStore.getState();
      if (which === 'palette') s.setPaletteOpen(!s.paletteOpen);
      else if (s.activeProjectId) s.setSearchOpen(!s.searchOpen);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="app">
      <TitleBar />
      <div className="main">
      {active && sidebarOpen && <Explorer projectId={active} />}
      <div className="stage">
        {active ? (
          <>
            <Canvas key={active} projectId={active} />
            <ContextMenu projectId={active} />
            <UpdateBanner />
          </>
        ) : (
          <div className="empty">
            <h1>Quadro</h1>
            <p>{loaded && noProjects ? 'Nenhum projeto aberto.' : 'Conectando ao daemon…'}</p>
            {loaded && <button className="primary" onClick={() => setPicker(true)}>Abrir projeto</button>}
          </div>
        )}
      </div>
      {active && coordOpen && <CoordinatorPanel key={active} projectId={active} />}
      </div>
      {switchPaneId && <SwitchAgentDialog paneId={switchPaneId} />}
      {agentDialog && active && <NewAgentDialog projectId={active} at={agentDialog} team={agentDialog.team === true} onClose={() => setAgentDialog(null)} />}
      {teamWizard && <TeamWizard open={teamWizard} />}
      {clisOpen && <ClisPanel />}
      {promptsOpen && <PromptLibrary />}
      {picker && <ProjectPicker />}
      {settingsOpen && <SettingsModal />}
      {paletteOpen && <CommandPalette />}
      {searchOpen && active && <GlobalSearch projectId={active} />}
      <UpdateConfirm />
      <WorktreeCloseDialog />
      <TemplateNameDialog />
      {notices.length > 0 && (
        <div className="notices">
          {notices.map((n) => (
            <div key={n.id} className="notice" onClick={() => dismissNotice(n.id)}>
              {n.text}
              {n.action && (
                <button
                  className="primary"
                  data-testid="notice-action"
                  onClick={(e) => {
                    e.stopPropagation();
                    const { method, paneId } = n.action!;
                    dismissNotice(n.id);
                    daemon.call(method, { paneId }).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
                  }}
                >
                  {n.action.label}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {error && (
        <div className="toast" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}
    </div>
  );
}
