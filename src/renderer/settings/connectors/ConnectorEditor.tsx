import { useEffect, useState } from 'react';
import type { ConnectorInputParsed, ConnectorListItem, RegistryOptionalEnv, RuntimeCheck } from '../../../shared/connectors.js';
import { daemon } from '../../daemon/client.js';
import { commandPreview, formFromInput, inputFromForm, runtimeHint, type ConnectorForm as Form, type EnvRow } from './connectorForm.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Where a form opened from the registry came from, and what the user must look at before saving. */
export interface RegistryOrigin {
  registryName: string;
  version: string;
  repoUrl?: string;
  warnings: string[];
  optionalEnv: RegistryOptionalEnv[];
}

/** Create/edit form of one connector (Configurações → Conectores). */
export function ConnectorEditor({
  id,
  initial,
  origin,
  onSaved,
  onCancel,
}: {
  id?: string;
  initial: Form;
  origin?: RegistryOrigin;
  onSaved: (c: ConnectorListItem) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<Form>(initial);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeCheck | undefined>();
  const [paste, setPaste] = useState<{ text: string; items?: ConnectorInputParsed[]; warnings?: string[] } | undefined>();

  const set = (patch: Partial<Form>): void => setForm((f) => ({ ...f, ...patch }));
  const setEnv = (i: number, patch: Partial<EnvRow>): void => setForm((f) => ({ ...f, env: f.env.map((e, j) => (j === i ? { ...e, ...patch } : e)) }));

  // Prerequisite check (npx, uvx, docker...) once the command stops changing.
  useEffect(() => {
    const cmd = form.command.trim();
    setRuntime(undefined);
    if (cmd === '') return;
    const t = setTimeout(() => {
      daemon.call('connectors.checkRuntime', { command: cmd }).then(setRuntime, () => undefined);
    }, 500);
    return () => clearTimeout(t);
  }, [form.command]);

  const save = (): void => {
    const r = inputFromForm(form);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setBusy(true);
    setError(undefined);
    daemon
      .call('connectors.save', { ...(id !== undefined && { id }), input: r.input })
      .then(onSaved, (e: unknown) => setError(errMsg(e)))
      .finally(() => setBusy(false));
  };

  const readPaste = (): void => {
    if (!paste) return;
    daemon.call('connectors.parseJson', { text: paste.text }).then(
      (r) => {
        if (r.items.length === 1 && r.items[0]) use(r.items[0], r.warnings);
        else setPaste({ ...paste, items: r.items, warnings: r.warnings });
      },
      (e: unknown) => setPaste({ ...paste, warnings: [errMsg(e)] }),
    );
  };
  const use = (item: ConnectorInputParsed, warnings: string[] = []): void => {
    // Editing keeps the stored secrets list: the ones the pasted server lacks are deleted on save.
    setForm((f) => ({ ...formFromInput(item), storedSecrets: f.storedSecrets }));
    setPaste(warnings.length > 0 ? { text: '', warnings } : undefined);
  };

  const hint = runtimeHint(form.command);
  const preview = commandPreview(form);

  return (
    <div className="cf" data-testid="connector-form">
      <div className="cf-head">
        <strong>{id ? `Editar ${initial.name}` : 'Novo conector'}</strong>
        <button className="link" onClick={() => setPaste(paste ? undefined : { text: '' })} data-testid="cf-paste">
          Colar JSON
        </button>
      </div>
      {origin && (
        <div className="cf-origin" data-testid="cf-origin">
          <div>
            Do catálogo oficial: <code>{origin.registryName}</code> {origin.version}
            {origin.repoUrl && (
              <>
                {' · '}
                <a href={origin.repoUrl} target="_blank" rel="noreferrer">
                  repositório
                </a>
              </>
            )}
          </div>
          <p className="rules-note warn">O catálogo diz de onde vem o servidor, não garante que é seguro. Confira o repositório e o comando abaixo antes de salvar.</p>
          {origin.warnings.map((w) => (
            <p key={w} className="rules-note warn" data-testid="cf-origin-warning">
              {w}
            </p>
          ))}
          {origin.optionalEnv.length > 0 && (
            <div className="cf-optional">
              <span>Variáveis opcionais:</span>
              {origin.optionalEnv.map((o) => {
                const added = form.env.some((e) => e.name === o.name);
                return (
                  <button
                    key={o.name}
                    className="link"
                    disabled={added}
                    title={o.description}
                    onClick={() => set({ env: [...form.env, { name: o.name, value: '', secret: o.isSecret, isSet: false }] })}
                  >
                    {added ? `${o.name} ✓` : `+ ${o.name}`}
                    {o.isSecret ? ' (segredo)' : ''}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {paste && (
        <div className="cf-paste">
          {paste.items === undefined && (
            <>
              <textarea rows={6} value={paste.text} onChange={(e) => setPaste({ text: e.target.value })} spellCheck={false} placeholder='{"mcpServers": {"nome": {"command": "npx", "args": ["-y", "pacote"]}}}' aria-label="JSON do servidor" data-testid="cf-paste-text" />
              <div className="upd-actions">
                <button onClick={readPaste} disabled={paste.text.trim() === ''} data-testid="cf-paste-read">
                  Ler
                </button>
              </div>
            </>
          )}
          {paste.items !== undefined && paste.items.length > 1 && (
            <div className="cf-pick">
              <span>Vários servidores no JSON; escolha um (para trazer todos, use Importar):</span>
              {paste.items.map((it) => (
                <button key={it.name} onClick={() => use(it, paste.warnings)}>
                  {it.name}
                </button>
              ))}
            </div>
          )}
          {paste.warnings?.map((w) => (
            <p key={w} className="rules-note warn">
              {w}
            </p>
          ))}
        </div>
      )}

      <div className="cf-grid">
        <label>
          <span>Nome</span>
          <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="github" spellCheck={false} data-testid="cf-name" />
        </label>
        <label>
          <span>Descrição</span>
          <input value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={200} placeholder="Para que serve (os agentes leem isto)" />
        </label>
        <label>
          <span>Comando</span>
          <input value={form.command} onChange={(e) => set({ command: e.target.value })} placeholder="npx" spellCheck={false} data-testid="cf-command" />
        </label>
        <label>
          <span>Argumentos (um por linha)</span>
          <textarea rows={Math.min(6, Math.max(2, form.args.split('\n').length))} value={form.args} onChange={(e) => set({ args: e.target.value })} spellCheck={false} placeholder={'-y\n@modelcontextprotocol/server-github'} data-testid="cf-args" />
        </label>
      </div>
      {runtime && !runtime.found && (
        <p className="rules-note warn" data-testid="cf-runtime">
          Não achei <code>{form.command.trim()}</code> neste computador.{hint ? ` Instale ${hint} antes de usar este conector.` : ''}
        </p>
      )}
      {preview && (
        <div className="cf-preview">
          <span>Comando exato:</span>
          <code data-testid="cf-preview">{preview}</code>
        </div>
      )}

      <h3 className="rules-h">Variáveis de ambiente</h3>
      <p className="rules-note">Segredos ficam cifrados no Windows (DPAPI) e só chegam ao servidor pelo ambiente; nunca aparecem de novo aqui.</p>
      <div className="cf-env">
        {form.env.map((row, i) => (
          <div className="cf-env-row" key={i}>
            <input value={row.name} onChange={(e) => setEnv(i, { name: e.target.value })} placeholder="NOME" spellCheck={false} aria-label="Nome da variável" disabled={row.isSet} />
            <input
              type={row.secret ? 'password' : 'text'}
              value={row.value}
              onChange={(e) => setEnv(i, { value: e.target.value })}
              placeholder={row.isSet ? 'definido — digite para trocar' : 'valor'}
              spellCheck={false}
              autoComplete="off"
              aria-label={`Valor de ${row.name || 'variável'}`}
            />
            <label className="cf-secret" title="Guardar cifrado">
              <input type="checkbox" checked={row.secret} onChange={(e) => setEnv(i, { secret: e.target.checked })} disabled={row.isSet} /> segredo
            </label>
            <button className="link" onClick={() => set({ env: form.env.filter((_, j) => j !== i) })}>
              {row.isSet ? 'apagar' : 'remover'}
            </button>
          </div>
        ))}
        <button onClick={() => set({ env: [...form.env, { name: '', value: '', secret: false, isSet: false }] })}>Adicionar variável</button>
      </div>

      <h3 className="rules-h">Como roda</h3>
      <div className="set-rows">
        <label className="set-row">
          <span className="set-row-label-strong">Pasta de trabalho</span>
          <select value={form.cwd} onChange={(e) => set({ cwd: e.target.value as Form['cwd'] })}>
            <option value="project">Pasta do projeto</option>
            <option value="fixed">Pasta fixa</option>
          </select>
        </label>
        {form.cwd === 'fixed' && (
          <label className="set-row">
            <span className="set-row-label-strong">Pasta fixa</span>
            <input className="cf-wide" value={form.fixedCwd} onChange={(e) => set({ fixedCwd: e.target.value })} spellCheck={false} placeholder="C:\pasta" />
          </label>
        )}
        <label className="set-row">
          <span>
            <span className="set-row-label-strong">Um processo</span>
            <span className="set-row-hint">Por projeto: os agentes do projeto dividem o mesmo servidor. Por painel: cada agente tem o seu.</span>
          </span>
          <select value={form.sharing} onChange={(e) => set({ sharing: e.target.value as Form['sharing'] })}>
            <option value="project">por projeto</option>
            <option value="pane">por painel</option>
          </select>
        </label>
        <label className="set-row">
          <span className="set-row-label-strong">Desligar após (min sem uso)</span>
          <input className="rules-num" inputMode="numeric" value={form.idleMinutes} onChange={(e) => set({ idleMinutes: e.target.value })} />
        </label>
        <label className="set-row">
          <span className="set-row-label-strong">Tempo máximo de uma chamada (s)</span>
          <input className="rules-num" inputMode="numeric" value={form.callTimeoutSec} onChange={(e) => set({ callTimeoutSec: e.target.value })} />
        </label>
        <label className="set-row set-toggle">
          <span>
            <span className="set-row-label-strong">Ativo</span>
            <span className="set-row-hint">Desativado, nenhum agente usa este conector (nem nos projetos onde está ligado).</span>
          </span>
          <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        </label>
      </div>

      {error && (
        <p className="rules-error" data-testid="cf-error">
          {error}
        </p>
      )}
      <div className="upd-actions">
        <button className="primary" disabled={busy} onClick={save} data-testid="cf-save">
          Salvar
        </button>
        <button disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
