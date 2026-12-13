import { useCallback, useEffect, useState } from 'react';
import { MAX_FACTS, MAX_FACTS_BYTES, byteLength, type ProjectMemory } from '../../shared/projectMemory.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const when = (ts: number): string => new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Settings → Memória do projeto (0.10, G5): facts the teams keep, the decision log and the export to the repository. */
export function MemorySection() {
  const projectId = useStore((s) => s.activeProjectId);
  const project = useStore((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const connected = useStore((s) => s.connection === 'connected');
  const [mem, setMem] = useState<ProjectMemory | undefined>();
  const [editing, setEditing] = useState<{ id: string; text: string } | undefined>();
  const [preview, setPreview] = useState<{ path: string; content: string; exists: boolean } | undefined>();
  const [saved, setSaved] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!projectId) return;
    daemon.call('memory.get', { projectId }).then(setMem, (e: unknown) => setError(errMsg(e)));
  }, [projectId]);
  useEffect(() => {
    setMem(undefined);
    setPreview(undefined);
    if (connected) load();
  }, [connected, load]);
  useEffect(() => daemon.on('memory.changed', (d) => d.projectId === projectId && load()), [projectId, load]);

  if (!projectId || !project) return <p className="rules-note">Abra um projeto para ver a memória dele.</p>;
  if (!mem) return <p className="rules-note">{error ?? 'Carregando…'}</p>;

  const run = <T,>(p: Promise<T>, then: (r: T) => void): void => {
    setBusy(true);
    setError(undefined);
    p.then(then, (e: unknown) => setError(errMsg(e))).finally(() => setBusy(false));
  };
  const saveFact = (): void => {
    if (!editing) return;
    run(daemon.call('memory.updateFact', { projectId, id: editing.id, text: editing.text }), (m) => {
      setMem(m);
      setEditing(undefined);
    });
  };
  const deleteFact = (id: string): void => run(daemon.call('memory.deleteFact', { projectId, id }), setMem);
  const openPreview = (): void => {
    setSaved(undefined);
    run(daemon.call('memory.exportPreview', { projectId }), setPreview);
  };
  const confirmExport = (): void =>
    run(daemon.call('memory.exportSave', { projectId }), (r) => {
      setPreview(undefined);
      setSaved(r.path);
    });
  const bytes = mem.facts.reduce((n, f) => n + byteLength(f.text), 0);

  return (
    <div className="rules" data-testid="memory-section">
      <p className="rules-note">
        Projeto <strong>{project.name}</strong> · guardada no Quadro. Os líderes e o Coordenador escrevem; os workers recebem os fatos no começo da tarefa.
      </p>

      <h3 className="rules-h">
        Fatos{' '}
        <span className="rules-chip">
          {mem.facts.length} de {MAX_FACTS} · {Math.round(bytes / 102.4) / 10} de {MAX_FACTS_BYTES / 1024} KB
        </span>
      </h3>
      {mem.facts.length === 0 && <p className="rules-note">Nenhum fato ainda. Peça ao líder: "guarde na memória que…".</p>}
      <ul className="mem-list">
        {mem.facts.map((f) => (
          <li key={f.id} className="mem-item" data-testid="memory-fact">
            {editing?.id === f.id ? (
              <>
                <textarea rows={3} value={editing.text} onChange={(e) => setEditing({ id: f.id, text: e.target.value })} aria-label="Texto do fato" />
                <div className="upd-actions">
                  <button className="primary" disabled={busy || editing.text.trim() === ''} onClick={saveFact}>
                    Salvar
                  </button>
                  <button disabled={busy} onClick={() => setEditing(undefined)}>
                    Cancelar
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="mem-text">{f.text}</span>
                <span className="mem-meta">
                  {f.by} · {when(f.ts)}
                </span>
                <span className="mem-actions">
                  <button className="link" disabled={busy} onClick={() => setEditing({ id: f.id, text: f.text })}>
                    editar
                  </button>
                  <button className="link" disabled={busy} onClick={() => deleteFact(f.id)} data-testid="memory-delete">
                    apagar
                  </button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>

      <h3 className="rules-h">
        Decisões <span className="rules-chip">{mem.decisions.length}</span>
      </h3>
      {mem.decisions.length === 0 && <p className="rules-note">Nenhuma decisão registrada.</p>}
      <ul className="mem-list mem-log">
        {mem.decisions.map((d) => (
          <li key={d.id} className="mem-item" data-testid="memory-decision">
            <span className="mem-text">{d.decision}</span>
            {d.why && <span className="mem-why">Por quê: {d.why}</span>}
            <span className="mem-meta">
              {d.by} · {when(d.ts)}
            </span>
          </li>
        ))}
      </ul>

      {error && <p className="rules-error">{error}</p>}
      {saved && <p className="rules-note">Gravado em {saved}.</p>}
      {preview ? (
        <div className="rules-draft" data-testid="memory-preview">
          <p className="rules-note">
            {preview.exists ? 'Vai substituir' : 'Vai criar'} <strong>{preview.path}</strong>:
          </p>
          <pre className="mem-preview">{preview.content}</pre>
          <div className="upd-actions">
            <button className="primary" disabled={busy} onClick={confirmExport} data-testid="memory-export-confirm">
              Gravar
            </button>
            <button disabled={busy} onClick={() => setPreview(undefined)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="upd-actions">
          <button disabled={busy} onClick={openPreview} data-testid="memory-export">
            Gravar em .quadro/memoria.md
          </button>
        </div>
      )}
    </div>
  );
}
