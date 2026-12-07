import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describeUpdateStatus } from '../../shared/updates.js';
import { useUpdates } from './updateStore.js';

/** Release-note links open in the system browser (the window's open handler does that for `_blank`). */
const NOTE_COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
};

function formatWhen(ms: number | undefined): string {
  if (ms === undefined) return 'Nunca';
  return new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

/** Settings → Atualizações: status, auto-install toggle, actions and release notes. */
export function UpdatesSection({ version }: { version: string | undefined }) {
  const s = useUpdates((x) => x.state);
  const { check, install, cancelSchedule, setAuto, openFolder } = useUpdates.getState();
  if (!s) {
    return (
      <div className="set-rows">
        <div className="set-row">
          <span className="set-row-label">Versão atual</span>
          <span className="set-row-value">{version ?? '…'}</span>
        </div>
      </div>
    );
  }
  const busy = s.status === 'checking' || s.status === 'downloading' || s.status === 'installing';
  const downloaded = (s.status === 'ready' || s.status === 'scheduled') && s.latest;
  return (
    <div className="upd">
      <div className="set-rows">
        <div className="set-row">
          <span className="set-row-label">Versão atual</span>
          <span className="set-row-value">{s.current}</span>
        </div>
        <div className="set-row">
          <span className="set-row-label">Status</span>
          <span className={`set-row-value${s.status === 'error' ? ' danger' : ''}`}>{describeUpdateStatus(s)}</span>
        </div>
        {downloaded && (
          <div className="set-row">
            <span className="set-row-label">Versão baixada</span>
            <span className="set-row-value">{s.latest}</span>
          </div>
        )}
        {s.error && s.status !== 'error' && (
          <div className="set-row">
            <span className="set-row-label">Último erro</span>
            <span className="set-row-value danger">{s.error}</span>
          </div>
        )}
        <div className="set-row">
          <span className="set-row-label">Última verificação</span>
          <span className="set-row-value">{formatWhen(s.lastCheckedAt)}</span>
        </div>
        <label className="set-row set-toggle">
          <span>
            <span className="set-row-label-strong">Instalar atualizações automaticamente</span>
            <span className="set-row-hint">Quando nenhum agente estiver trabalhando por 1 minuto.</span>
          </span>
          <input type="checkbox" className="switch" checked={s.auto} onChange={(e) => void setAuto(e.target.checked)} />
        </label>
      </div>
      <div className="upd-actions">
        <button disabled={busy} onClick={() => void check()}>
          {s.status === 'checking' ? 'Verificando…' : 'Verificar agora'}
        </button>
        {s.status === 'ready' && s.unverified && <button onClick={openFolder}>Abrir pasta</button>}
        {(s.status === 'ready' || s.status === 'scheduled') && !s.unverified && (
          <button className="primary" onClick={() => void install()}>
            Instalar e reiniciar
          </button>
        )}
        {s.status === 'scheduled' && <button onClick={() => void cancelSchedule()}>Cancelar instalação agendada</button>}
      </div>
      {s.latest && s.notes && (
        <div className="upd-notes">
          <h3>Novidades da {s.latest}</h3>
          <div className="markdown">
            <Markdown remarkPlugins={[remarkGfm]} skipHtml components={NOTE_COMPONENTS}>
              {s.notes}
            </Markdown>
          </div>
        </div>
      )}
    </div>
  );
}
