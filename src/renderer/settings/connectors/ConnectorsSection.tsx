import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectorListItem, ConnectorSource, ConnectorState, ConnectorTestResult, RegistryHit } from '../../../shared/connectors.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';
import { ConnectorEditor, type RegistryOrigin } from './ConnectorEditor.js';
import { emptyForm, formFromConnector, formFromInput, type ConnectorForm as Form } from './connectorForm.js';
import { ImportPanel } from './ImportPanel.js';
import { RegistrySearch } from './RegistrySearch.js';
import { ToolPolicies } from './ToolPolicies.js';

type Tab = 'mine' | 'search' | 'import';
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const STATE_LABEL: Record<ConnectorState, string> = { stopped: 'desligado', starting: 'ligando…', ready: 'ligado', failed: 'falhou' };
const SOURCE_LABEL: Record<ConnectorSource, string> = { manual: 'manual', registry: 'registro', claude: 'Claude', codex: 'Codex' };

/** Settings → Conectores: the catalog, each connector's switch in the active project, test, edit and tool policies. */
export function ConnectorsSection() {
  const projectId = useStore((s) => s.activeProjectId);
  const project = useStore((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const connected = useStore((s) => s.connection === 'connected');
  const [tab, setTab] = useState<Tab>('mine');
  const [list, setList] = useState<ConnectorListItem[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [editing, setEditing] = useState<{ id?: string; form: Form; origin?: RegistryOrigin } | undefined>();
  const [updates, setUpdates] = useState<Record<string, string>>({});
  const [updating, setUpdating] = useState<string | undefined>();
  const [tests, setTests] = useState<Record<string, ConnectorTestResult | 'running'>>({});
  const [toolsOpen, setToolsOpen] = useState<string | undefined>();
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>();
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = useCallback(() => {
    daemon.call('connectors.list', projectId ? { projectId } : {}).then(
      (l) => {
        setList(l);
        setError(undefined);
      },
      (e: unknown) => setError(errMsg(e)),
    );
  }, [projectId]);
  /** Live topics come in bursts (start → ready → tools): one reload after they settle. */
  const reloadSoon = useCallback(() => {
    clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(load, 150);
  }, [load]);

  useEffect(() => {
    if (connected) load();
  }, [connected, load]);
  // New registry versions: asked once, when the screen opens (one GET per registry connector).
  useEffect(() => {
    if (!connected) return;
    let live = true;
    daemon.call('connectors.checkUpdates', {}).then(
      (u) => live && setUpdates(Object.fromEntries(u.map((x) => [x.id, x.latest]))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [connected]);
  useEffect(() => {
    const offs = [daemon.on('connectors.changed', reloadSoon), daemon.on('connectors.state', reloadSoon)];
    return () => {
      offs.forEach((off) => off());
      clearTimeout(reloadTimer.current);
    };
  }, [reloadSoon]);

  const act = (p: Promise<unknown>): void => void p.catch((e: unknown) => setError(errMsg(e)));
  const test = (c: ConnectorListItem): void => {
    setTests((t) => ({ ...t, [c.id]: 'running' }));
    daemon
      .call('connectors.test', { id: c.id, ...(projectId && { projectId }) })
      .then(
        (r) => setTests((t) => ({ ...t, [c.id]: r })),
        (e: unknown) => setTests((t) => ({ ...t, [c.id]: { ok: false, ms: 0, error: errMsg(e) } })),
      );
  };

  const addFromRegistry = (h: RegistryHit): void => {
    if (!h.draft) return;
    setEditing({
      form: formFromInput(h.draft.input),
      origin: { registryName: h.registryName, version: h.version, ...(h.repoUrl !== undefined && { repoUrl: h.repoUrl }), warnings: h.draft.warnings, optionalEnv: h.draft.optionalEnv },
    });
    setTab('mine');
  };
  const update = (c: ConnectorListItem, version: string): void => {
    setUpdating(c.id);
    daemon
      .call('connectors.applyUpdate', { id: c.id, version })
      .then(
        () => setUpdates(({ [c.id]: _done, ...rest }) => rest),
        (e: unknown) => setError(errMsg(e)),
      )
      .finally(() => setUpdating(undefined));
  };

  const tabs = (
    <div className="cn-tabs" role="tablist">
      {(
        [
          ['mine', 'Meus conectores'],
          ['search', 'Buscar'],
          ['import', 'Importar'],
        ] as const
      ).map(([id, label]) => (
        <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)} data-testid={`connectors-tab-${id}`}>
          {label}
        </button>
      ))}
    </div>
  );

  if (tab === 'search') {
    return (
      <div className="rules" data-testid="connectors-section">
        {tabs}
        <RegistrySearch onAdd={addFromRegistry} />
      </div>
    );
  }
  if (tab === 'import') {
    return (
      <div className="rules" data-testid="connectors-section">
        {tabs}
        <ImportPanel {...(projectId && { projectId })} onImported={load} />
      </div>
    );
  }

  if (editing) {
    return (
      <div className="rules" data-testid="connectors-section">
        <ConnectorEditor
          {...(editing.id !== undefined && { id: editing.id })}
          initial={editing.form}
          {...(editing.origin && { origin: editing.origin })}
          onSaved={() => {
            setEditing(undefined);
            load();
          }}
          onCancel={() => setEditing(undefined)}
        />
      </div>
    );
  }

  return (
    <div className="rules" data-testid="connectors-section">
      {tabs}
      <p className="rules-note">
        {project ? (
          <>
            A chave <strong>neste projeto</strong> vale para <strong>{project.name}</strong>. Os agentes veem só os conectores ligados no projeto.
          </>
        ) : (
          'Abra um projeto para escolher quais conectores ele usa.'
        )}
      </p>
      {error && <p className="rules-error">{error}</p>}
      {!list && !error && <p className="rules-note">Carregando…</p>}
      {list?.length === 0 && <p className="rules-note">Nenhum conector ainda. Busque no catálogo, importe do Claude Code/Codex, cadastre à mão ou cole o JSON de configuração de um servidor MCP.</p>}
      <ul className="cn-list">
        {list?.map((c) => {
          const t = tests[c.id];
          const running = c.state === 'ready' || c.state === 'starting';
          return (
            <li key={c.id} className="cn-item" data-testid="connector-row" data-name={c.name} data-state={c.state}>
              <div className="cn-row">
                <div className="cn-main">
                  <div className="cn-title">
                    <strong>{c.name}</strong>
                    <span className="rules-chip">{SOURCE_LABEL[c.source]}</span>
                    <span className={`cn-state ${c.state}`} data-testid="connector-state">
                      {STATE_LABEL[c.state]}
                      {c.panes > 0 ? ` · ${c.panes} ${c.panes === 1 ? 'painel' : 'painéis'}` : ''}
                    </span>
                    {!c.enabled && <span className="rules-chip">desativado</span>}
                    {c.version !== undefined && c.source === 'registry' && <span className="rules-chip">{c.version}</span>}
                    {updates[c.id] !== undefined && (
                      <span className="rules-chip warn" data-testid="connector-new-version">
                        versão nova: {updates[c.id]}
                      </span>
                    )}
                  </div>
                  {c.description && <div className="cn-desc">{c.description}</div>}
                  {c.state === 'failed' && c.lastError && <div className="rules-error">{c.lastError}</div>}
                </div>
                {projectId && (
                  <label className="cn-switch" title="Os agentes deste projeto podem usar">
                    <input type="checkbox" checked={c.inProject === true} onChange={(e) => act(daemon.call('connectors.setProject', { projectId, id: c.id, on: e.target.checked }))} data-testid="connector-in-project" /> neste projeto
                  </label>
                )}
              </div>
              <div className="cn-actions">
                <button disabled={t === 'running'} onClick={() => test(c)} data-testid="connector-test">
                  {t === 'running' ? 'Testando…' : 'Testar'}
                </button>
                <button onClick={() => setEditing({ id: c.id, form: formFromConnector(c) })} data-testid="connector-edit">
                  Editar
                </button>
                {updates[c.id] !== undefined && (
                  <button disabled={updating === c.id} onClick={() => update(c, updates[c.id]!)} title="Troca a versão no comando; segredos e regras ficam. O servidor ligado é desligado." data-testid="connector-update">
                    {updating === c.id ? 'Atualizando…' : 'Atualizar'}
                  </button>
                )}
                <button onClick={() => setToolsOpen(toolsOpen === c.id ? undefined : c.id)} data-testid="connector-tools">
                  Ferramentas{c.toolsCache ? ` (${c.toolsCache.length})` : ''}
                </button>
                {running && (
                  <button onClick={() => act(daemon.call('connectors.stop', { id: c.id }))} data-testid="connector-stop">
                    Desligar agora
                  </button>
                )}
                {confirmDelete === c.id ? (
                  <>
                    <span className="cn-confirm">Apagar {c.name} e os segredos dele?</span>
                    <button className="danger" onClick={() => act(daemon.call('connectors.delete', { id: c.id }).then(() => setConfirmDelete(undefined)))} data-testid="connector-delete-confirm">
                      Apagar
                    </button>
                    <button onClick={() => setConfirmDelete(undefined)}>Cancelar</button>
                  </>
                ) : (
                  <button onClick={() => setConfirmDelete(c.id)} data-testid="connector-delete">
                    Apagar
                  </button>
                )}
              </div>
              {t && t !== 'running' && (
                <div className={`cn-test ${t.ok ? 'ok' : 'fail'}`} data-testid="connector-test-result">
                  {t.ok
                    ? `Funcionou em ${(t.ms / 1000).toFixed(1)} s: ${t.serverName ?? 'servidor'}${t.serverVersion ? ` ${t.serverVersion}` : ''}, ${t.tools?.length ?? 0} ferramenta${t.tools?.length === 1 ? '' : 's'}.`
                    : `Não ligou: ${t.error ?? 'erro desconhecido'}`}
                  {t.stderr && <pre className="mem-preview">{t.stderr}</pre>}
                </div>
              )}
              {toolsOpen === c.id && <ToolPolicies connector={c} />}
            </li>
          );
        })}
      </ul>
      <div className="upd-actions">
        <button className="primary" onClick={() => setEditing({ form: emptyForm() })} data-testid="connectors-new">
          Novo conector
        </button>
      </div>
    </div>
  );
}
