import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { resolveSection, SETTINGS_SECTIONS } from './sections.js';
import { ConnectorsSection } from './connectors/ConnectorsSection.js';
import { MemorySection } from './MemorySection.js';
import { RulesSection } from './RulesSection.js';
import { UpdatesSection } from './UpdatesSection.js';

/** Settings dialog: section navigation on the left, the active section on the right. */
export function SettingsModal() {
  const sectionId = useStore((s) => s.settingsSection);
  const setSection = useStore((s) => s.setSettingsSection);
  const [version, setVersion] = useState<string | undefined>();
  const section = resolveSection(sectionId);

  useEffect(() => {
    void daemon
      .main<{ version: string }>('app-info')
      .then((info) => setVersion(info.version))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setSection(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [setSection]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setSection(null)}>
      <div className="settings" role="dialog" aria-modal="true" aria-label="Configurações">
        <nav className="set-nav">
          <div className="set-nav-title">Configurações</div>
          {SETTINGS_SECTIONS.map((s) => (
            <button key={s.id} className={`set-nav-item${s.id === section.id ? ' active' : ''}`} onClick={() => setSection(s.id)}>
              <Icon name={s.icon} />
              <span>{s.label}</span>
            </button>
          ))}
          <div className="set-nav-version">Quadro {version ?? ''}</div>
        </nav>
        <section className="set-body">
          <header className="set-head">
            <div>
              <h2>{section.title}</h2>
              <p>{section.subtitle}</p>
            </div>
            <button className="tb-icon" title="Fechar (Esc)" onClick={() => setSection(null)}>
              <Icon name="close" size={14} />
            </button>
          </header>
          <div className="set-content">{section.id === 'updates' && <UpdatesSection version={version} />}
            {section.id === 'rules' && <RulesSection />}
            {section.id === 'memory' && <MemorySection />}
            {section.id === 'connectors' && <ConnectorsSection />}
          </div>
        </section>
      </div>
    </div>
  );
}
