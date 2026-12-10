import { useCallback, useEffect, useState } from 'react';
import type { ProjectRulesResult } from '../../shared/protocol.js';
import { resolveRules } from '../../shared/rules.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';
import { fileFromForm, formFromFile, formFromRules, type RulesForm } from './rulesForm.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const NO_GIT_NOTE = 'Sem git não há diff: as edições protegidas só são barradas no Claude, sem flagrante nem "verde suspeito".';

function formOf(r: ProjectRulesResult): RulesForm {
  return r.draft ? formFromFile(r.draft.file) : formFromRules(r.effective);
}

/** Settings → Regras do projeto: retry cap, protected paths, test commands and alarms of the active project. */
export function RulesSection() {
  const projectId = useStore((s) => s.activeProjectId);
  const project = useStore((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const connected = useStore((s) => s.connection === 'connected');
  const [res, setRes] = useState<ProjectRulesResult | undefined>();
  const [form, setForm] = useState<RulesForm | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const apply = useCallback((r: ProjectRulesResult) => {
    setRes(r);
    setForm(formOf(r));
    setError(undefined);
  }, []);

  const load = useCallback(() => {
    if (!projectId) return;
    daemon.call('rules.get', { projectId }).then(apply, (e: unknown) => setError(errMsg(e)));
  }, [projectId, apply]);

  useEffect(() => {
    setRes(undefined);
    setForm(undefined);
    if (connected) load();
  }, [connected, load]);
  useEffect(() => daemon.on('rules.changed', (d) => d.projectId === projectId && load()), [projectId, load]);

  if (!projectId || !project) return <p className="rules-note">Abra um projeto para ver as regras dele.</p>;
  if (!res || !form) return <p className="rules-note">{error ?? 'Carregando…'}</p>;

  const set = (patch: Partial<RulesForm>): void => setForm({ ...form, ...patch });
  const setGroup = (i: number, patch: Partial<RulesForm['groups'][number]>): void => set({ groups: form.groups.map((g, j) => (j === i ? { ...g, ...patch } : g)) });
  const preview = res.draft ? resolveRules(res.draft.file) : res.effective;
  const sourceOf = (name: string): string => preview.protected.find((g) => g.name === name)?.source ?? 'projeto';

  const save = (): void => {
    const r = fileFromForm(form);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setBusy(true);
    daemon
      .call('rules.save', { projectId, file: r.file })
      .then(apply, (e: unknown) => setError(errMsg(e)))
      .finally(() => setBusy(false));
  };
  const discard = (): void => {
    setBusy(true);
    daemon
      .call('rules.discardDraft', { projectId })
      .then(apply, (e: unknown) => setError(errMsg(e)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="rules" data-testid="rules-section">
      <p className="rules-note">
        Projeto <strong>{project.name}</strong> · {res.storage === 'file' ? 'arquivo .quadro/regras.json' : 'guardado no Quadro (sem git)'}
      </p>
      {res.error && (
        <p className="rules-error" data-testid="rules-file-error">
          Arquivo inválido: usando o padrão. {res.error}
        </p>
      )}
      {res.draft && (
        <div className="rules-draft" data-testid="rules-draft">
          <strong>Sugestão para este projeto</strong> (nada foi aplicado ainda).
          {res.draft.found.length > 0 ? (
            <ul>
              {res.draft.found.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : (
            <span> Nada específico foi detectado; valem os grupos padrão.</span>
          )}
        </div>
      )}
      {!res.git && <p className="rules-note warn">{NO_GIT_NOTE}</p>}

      <div className="set-rows">
        <label className="set-row">
          <span className="set-row-label-strong">
            Teto de correções por worker <span className="rules-chip">{preview.sources.retryCap}</span>
          </span>
          <input className="rules-num" inputMode="numeric" value={form.retryCap} onChange={(e) => set({ retryCap: e.target.value })} data-testid="rules-cap" />
        </label>
        <label className="set-row">
          <span className="set-row-label-strong">
            Alarme: worker em silêncio (min) <span className="rules-chip">{preview.sources.alarms}</span>
          </span>
          <input className="rules-num" inputMode="numeric" value={form.workerSilentMin} onChange={(e) => set({ workerSilentMin: e.target.value })} />
        </label>
        <label className="set-row">
          <span className="set-row-label-strong">Alarme: aprovação esperando (min)</span>
          <input className="rules-num" inputMode="numeric" value={form.approvalWaitMin} onChange={(e) => set({ approvalWaitMin: e.target.value })} />
        </label>
      </div>

      <h3 className="rules-h">Caminhos protegidos</h3>
      <div className="rules-groups">
        {form.groups.map((g, i) => (
          <div className="rules-group" key={`${i}-${g.isNew ? 'n' : g.name}`}>
            <div className="rules-group-head">
              {g.isNew ? <input value={g.name} onChange={(e) => setGroup(i, { name: e.target.value })} aria-label="Nome do grupo" /> : <strong>{g.name}</strong>}
              <span className="rules-chip">{g.isNew ? 'projeto' : sourceOf(g.name)}</span>
              {g.isNew && (
                <button className="link" onClick={() => set({ groups: form.groups.filter((_, j) => j !== i) })}>
                  remover
                </button>
              )}
            </div>
            <textarea rows={Math.min(6, Math.max(2, g.paths.split('\n').length))} value={g.paths} onChange={(e) => setGroup(i, { paths: e.target.value })} spellCheck={false} aria-label={`Caminhos do grupo ${g.name}`} />
          </div>
        ))}
        <div className="rules-group locked" data-testid="rules-group-quadro">
          <div className="rules-group-head">
            <strong>quadro</strong>
            <span className="rules-chip">fixo</span>
          </div>
          <textarea rows={1} value=".quadro/**" disabled aria-label="Caminhos do grupo quadro" />
        </div>
        <button onClick={() => set({ groups: [...form.groups, { name: 'novo-grupo', paths: '', source: 'projeto', isNew: true }] })}>Adicionar grupo</button>
      </div>

      <h3 className="rules-h">Comandos de teste</h3>
      <textarea rows={Math.min(5, Math.max(2, form.testCommands.split('\n').length))} value={form.testCommands} onChange={(e) => set({ testCommands: e.target.value })} spellCheck={false} aria-label="Comandos de teste" placeholder="npm test" />

      {error && !res.error && (
        <p className="rules-error" data-testid="rules-form-error">
          {error}
        </p>
      )}
      <div className="upd-actions">
        <button className="primary" disabled={busy} onClick={save} data-testid="rules-save">
          {res.git ? 'Gravar .quadro/regras.json' : 'Salvar no Quadro'}
        </button>
        {res.draft && (
          <button disabled={busy} onClick={discard} data-testid="rules-discard">
            Descartar sugestão
          </button>
        )}
      </div>
    </div>
  );
}
