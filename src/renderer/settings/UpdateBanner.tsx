import { showUpdateBanner } from '../../shared/updates.js';
import { Icon } from '../components/Icon.js';
import { useStore } from '../state/store.js';
import { useUpdates } from './updateStore.js';

/** Floating strip at the top of the canvas once an update is downloaded and verified. */
export function UpdateBanner() {
  const state = useUpdates((x) => x.state);
  const dismissed = useUpdates((x) => x.dismissed);
  const closed = useUpdates((x) => x.closed);
  if (!state || !showUpdateBanner(state, dismissed) || state.latest === closed) return null;
  const { install, dismiss, closeBanner } = useUpdates.getState();
  return (
    <div className="upd-banner" role="status">
      <Icon name="download" />
      <span className="upd-banner-text">Atualização pronta: v{state.latest}</span>
      <button className="link" onClick={() => useStore.getState().setSettingsSection('updates')}>
        Novidades
      </button>
      <button onClick={dismiss}>Depois</button>
      <button className="primary" onClick={() => void install()}>
        Instalar e reiniciar
      </button>
      <button className="tb-icon" title="Fechar" onClick={closeBanner}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

/** "N agentes estão trabalhando…" confirmation before installing. */
export function UpdateConfirm() {
  const busy = useUpdates((x) => x.confirmBusy);
  if (busy === null) return null;
  const { install, schedule, closeConfirm } = useUpdates.getState();
  const text = busy === 1 ? '1 agente está trabalhando e será interrompido.' : `${busy} agentes estão trabalhando e serão interrompidos.`;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeConfirm()}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-label="Instalar atualização">
        <h3>Instalar atualização</h3>
        <p>{text} Instalar agora?</p>
        <div className="modal-actions">
          <button onClick={closeConfirm}>Cancelar</button>
          <button onClick={() => void schedule()}>Agendar para quando terminarem</button>
          <button className="primary" onClick={() => void install(true)}>
            Instalar agora
          </button>
        </div>
      </div>
    </div>
  );
}
