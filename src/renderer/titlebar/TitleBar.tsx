import { Icon } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { UsageBar } from '../tabs/UsageBar.js';

const windowAction = (action: 'minimize' | 'toggleMaximize' | 'close'): void => {
  void daemon.main('window', { action }).catch(() => undefined);
};

/** Frameless title bar: panel toggles, project tabs, usage, app buttons and window controls. */
export function TitleBar() {
  const projects = useStore((s) => s.projects);
  const active = useStore((s) => s.activeProjectId);
  const setActive = useStore((s) => s.setActive);
  const closeProject = useStore((s) => s.closeProject);
  const setPicker = useStore((s) => s.setPicker);
  const connection = useStore((s) => s.connection);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const setPromptsOpen = useStore((s) => s.setPromptsOpen);
  const maximized = useStore((s) => s.windowMaximized);
  const coordOpen = useStore((s) => (active ? s.coordinatorOpen[active] === true : false));
  const setCoordinatorOpen = useStore((s) => s.setCoordinatorOpen);
  const setSettingsSection = useStore((s) => s.setSettingsSection);
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);

  return (
    <div className="titlebar">
      <div className="tb-left">
        <button
          className={`tb-icon${sidebarOpen ? ' on' : ''}`}
          title={sidebarOpen ? 'Esconder o explorador de times' : 'Mostrar o explorador de times'}
          onClick={() => setSidebarOpen(!sidebarOpen)}
        >
          <Icon name="panelLeft" />
        </button>
        <button
          className={`tb-icon${coordOpen ? ' on' : ''}`}
          title={coordOpen ? 'Esconder a barra do Coordenador' : 'Mostrar a barra do Coordenador'}
          disabled={!active}
          onClick={() => active && setCoordinatorOpen(active, !coordOpen)}
        >
          <Icon name="panelRight" />
        </button>
        <div className="tb-tabs">
          {projects.map((p) => (
            <div key={p.id} className={`tb-tab${p.id === active ? ' active' : ''}`} onClick={() => setActive(p.id)} title={p.path}>
              <span className="tb-tab-name">{p.name}</span>
              <button
                className="tb-tab-close"
                title="Fechar projeto"
                onClick={(e) => {
                  e.stopPropagation();
                  void closeProject(p.id);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
          <button className="tb-icon tb-add" title="Abrir projeto" onClick={() => setPicker(true)}>
            <Icon name="plus" size={14} />
          </button>
        </div>
      </div>
      <div className="tb-right">
        {connection !== 'connected' && <div className={`conn conn-${connection}`}>{connection === 'failed' ? 'daemon indisponível' : 'reconectando…'}</div>}
        <UsageBar />
        <button className="tb-icon" data-testid="tb-palette" title="Comandos e painéis (Ctrl+K; num terminal, Ctrl+Shift+K) · Buscar no projeto: Ctrl+Shift+F" onClick={() => setPaletteOpen(true)}>
          <Icon name="search" />
        </button>
        <button className="tb-icon" title="Seus prompts salvos" onClick={() => setPromptsOpen(true)}>
          <Icon name="prompts" />
        </button>
        <button className="tb-icon" title="Configurações (Ctrl+,)" onClick={() => setSettingsSection('updates')}>
          <Icon name="gear" />
        </button>
      </div>
      <div className="tb-window">
        <button className="tb-win" title="Minimizar" onClick={() => windowAction('minimize')}>
          <Icon name="minimize" size={14} />
        </button>
        <button className="tb-win" title={maximized ? 'Restaurar' : 'Maximizar'} onClick={() => windowAction('toggleMaximize')}>
          <Icon name={maximized ? 'restore' : 'maximize'} size={14} />
        </button>
        <button className="tb-win tb-close" title="Fechar (o Quadro continua na bandeja)" onClick={() => windowAction('close')}>
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  );
}
