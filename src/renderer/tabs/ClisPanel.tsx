import { useCallback, useEffect, useState } from 'react';
import type { MethodResult } from '../../shared/protocol.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { ageText, windowText } from './usageFormat.js';

type Status = MethodResult<'clis.status'>[number];
const NAMES: Record<Status['kind'], string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };
const USAGE_OF: Record<Status['kind'], 'claude' | 'codex' | 'antigravity'> = { claude: 'claude', codex: 'codex', agy: 'antigravity' };
const HOW_TO_LOGIN: Record<Status['kind'], string> = {
  claude: 'No terminal: claude  e depois /login',
  codex: 'No terminal: codex login',
  agy: 'Abra o agy uma vez no terminal e entre com sua conta',
};

/** Where each CLI is found, its version and usage; lets the user point to another executable. */
export function ClisPanel() {
  const setOpen = useStore((s) => s.setClisOpen);
  const usage = useStore((s) => s.usage);
  const [list, setList] = useState<Status[] | undefined>();
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const now = Date.now();

  const apply = useCallback((l: Status[]) => {
    setList(l);
    setPaths(Object.fromEntries(l.map((s) => [s.kind, s.custom ?? ''])));
  }, []);

  useEffect(() => {
    void daemon.call('clis.status', {}).then(apply).catch((e: unknown) => setError(String(e)));
  }, [apply]);

  const save = async (kind: Status['kind'], path: string): Promise<void> => {
    setError(undefined);
    try {
      apply(await daemon.call('clis.setPath', { kind, path }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="modal clis" onPointerDown={(e) => e.stopPropagation()}>
        <h2>CLIs dos agentes</h2>
        <p className="muted">
          O Quadro não guarda login: ele só abre os CLIs instalados, com a conta que cada um já tem. Instale e entre pelo terminal; aqui você confere e, se precisar, aponta outro executável.
        </p>
        {!list && <p>Verificando…</p>}
        {list?.map((s) => {
          const u = usage[USAGE_OF[s.kind]];
          return (
            <div key={s.kind} className="cli-row">
              <div className="cli-head">
                <span className={`dot ${s.found ? 'ok' : 'bad'}`} />
                <strong>{NAMES[s.kind]}</strong>
                <span className="muted">{s.found ? s.version ?? 'versão não informada' : 'não encontrado'}</span>
              </div>
              {s.found ? <div className="muted cli-path">{s.path}</div> : <div className="warn">{HOW_TO_LOGIN[s.kind]} (depois de instalar o CLI)</div>}
              {u && (
                <div className="muted">
                  {u.kind === 'quota' ? 'Cota' : 'Contexto'} ·{' '}
                  {u.windows.map((w) => windowText(w, now)).join(' · ')} · {ageText(u.updatedAt, now)}
                </div>
              )}
              <div className="cli-edit">
                <input
                  value={paths[s.kind] ?? ''}
                  placeholder="automático (deixe vazio) ou caminho do .exe"
                  onChange={(e) => setPaths((p) => ({ ...p, [s.kind]: e.target.value }))}
                />
                <button onClick={() => void save(s.kind, paths[s.kind] ?? '')}>Salvar</button>
              </div>
            </div>
          );
        })}
        {error && <small className="warn">{error}</small>}
        <div className="ag-actions">
          <button className="primary" onClick={() => setOpen(false)}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
