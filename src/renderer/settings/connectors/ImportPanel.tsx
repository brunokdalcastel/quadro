import { useCallback, useEffect, useState } from 'react';
import type { ImportApplyResult, ImportScanResult } from '../../../shared/connectors.js';
import { daemon } from '../../daemon/client.js';
import { commandPreview } from './connectorForm.js';
import { defaultSelection, importable, keysToImport, ORIGIN_LABEL } from './importModel.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Settings → Conectores → Importar (K9): servers already set up in Claude Code and Codex. The files are only
 * read; secret values stay on the daemon (this screen sees only their names).
 */
export function ImportPanel({ projectId, onImported }: { projectId?: string; onImported: () => void }) {
  const [scan, setScan] = useState<ImportScanResult | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportApplyResult | undefined>();

  const load = useCallback(() => {
    setError(undefined);
    daemon.call('connectors.importScan', projectId ? { projectId } : {}).then(
      (r) => {
        setScan(r);
        setSelected(defaultSelection(r.items));
      },
      (e: unknown) => setError(errMsg(e)),
    );
  }, [projectId]);
  useEffect(load, [load]);

  const toggle = (key: string, on: boolean): void =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const keys = scan ? keysToImport(scan.items, selected) : [];
  const apply = (): void => {
    if (keys.length === 0) return;
    setBusy(true);
    setResult(undefined);
    daemon
      .call('connectors.importApply', { keys, ...(projectId && { projectId }) })
      .then(
        (r) => {
          setResult(r);
          if (r.added.length > 0) onImported();
          load();
        },
        (e: unknown) => setError(errMsg(e)),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div className="rs" data-testid="import-panel">
      <p className="rules-note">
        Servidores MCP já configurados no Claude Code (<code>.claude.json</code>, do usuário e deste projeto) e no Codex (<code>config.toml</code>). O Quadro só lê esses arquivos, nunca
        muda nada neles. Variáveis com cara de segredo vão para o cofre. Depois de importar, ligue o conector em <strong>neste projeto</strong>.
      </p>
      {error && <p className="rules-error">{error}</p>}
      {scan?.warnings.map((w) => (
        <p key={w} className="rules-note warn">
          {w}
        </p>
      ))}
      {!scan && !error && <p className="rules-note">Lendo…</p>}
      {scan?.items.length === 0 && <p className="rules-note">Nenhum servidor MCP local encontrado no Claude Code nem no Codex.</p>}
      <ul className="cn-list">
        {scan?.items.map((c) => {
          const can = importable(c);
          return (
            <li key={c.key} className="cn-item" data-testid="import-item" data-key={c.key} data-status={c.status}>
              <div className="cn-row">
                <div className="cn-main">
                  <label className="cn-title im-pick">
                    <input type="checkbox" disabled={!can} checked={can && selected.has(c.key)} onChange={(e) => toggle(c.key, e.target.checked)} data-testid="import-check" />
                    <strong>{c.preview?.name ?? c.serverName}</strong>
                    <span className="rules-chip">{ORIGIN_LABEL[c.origin]}</span>
                    {c.alreadyAdded !== undefined && <span className="rules-chip">já adicionado como {c.alreadyAdded}</span>}
                    {c.disabledThere && <span className="rules-chip">desligado no Codex</span>}
                    {c.status === 'remote' && <span className="rules-chip warn">não suportado</span>}
                    {c.status === 'unreadable' && <span className="rules-chip warn">não consegui ler</span>}
                  </label>
                  {c.preview && <div className="cn-desc rs-name">{commandPreview({ command: c.preview.command, args: c.preview.args.join("\n") })}</div>}
                  {c.preview && c.preview.secretNames.length > 0 && (
                    <div className="cn-desc im-secrets">
                      Segredos (vão para o cofre):{' '}
                      {c.preview.secretNames.map((n) => (
                        <span key={n} className="rules-chip warn">
                          {n}
                        </span>
                      ))}
                    </div>
                  )}
                  {c.preview && Object.keys(c.preview.env).length > 0 && <div className="cn-desc">Variáveis: {Object.keys(c.preview.env).join(', ')}</div>}
                  {c.reason && <div className="rules-note warn">{c.reason}</div>}
                  {c.warnings.map((w) => (
                    <div key={w} className="rules-note">
                      {w}
                    </div>
                  ))}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {result && (
        <div className={`cn-test ${result.errors.length === 0 ? 'ok' : 'fail'}`} data-testid="import-result">
          {result.added.length > 0 && <div>Importados: {result.added.join(', ')}.</div>}
          {result.errors.map((e) => (
            <div key={e.key}>
              {e.key}: {e.error}
            </div>
          ))}
        </div>
      )}
      {scan && scan.items.length > 0 && (
        <div className="upd-actions">
          <button onClick={load} disabled={busy}>
            Ler de novo
          </button>
          <button className="primary" disabled={busy || keys.length === 0} onClick={apply} data-testid="import-apply">
            {busy ? 'Importando…' : `Importar selecionados${keys.length > 0 ? ` (${keys.length})` : ''}`}
          </button>
        </div>
      )}
    </div>
  );
}
