import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentId } from '../../shared/types.js';
import type { SavedPrompt } from '../../shared/prompts.js';
import { AGENT_NAME } from '../components/AgentIcon.js';
import { daemon } from '../daemon/client.js';
import { useStore } from '../state/store.js';

const AGENTS: AgentId[] = ['claude', 'codex', 'antigravity'];
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The user's saved prompts: create, edit, delete, copy, or start a new team with one. */
export function PromptLibrary() {
  const setOpen = useStore((s) => s.setPromptsOpen);
  const active = useStore((s) => s.activeProjectId);
  const focusPane = useStore((s) => s.focusPane);
  const [list, setList] = useState<SavedPrompt[] | undefined>();
  const [selected, setSelected] = useState<string | 'new'>('new');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [query, setQuery] = useState('');
  const [agent, setAgent] = useState<AgentId>('claude');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (select?: string) => {
    const l = await daemon.call('prompts.list', {});
    setList(l);
    const pick = l.find((p) => p.id === select) ?? (select === 'new' ? undefined : l[0]);
    setSelected(pick?.id ?? 'new');
    setTitle(pick?.title ?? '');
    setBody(pick?.body ?? '');
  }, []);

  useEffect(() => {
    void load().catch((e: unknown) => setMsg({ kind: 'err', text: errMsg(e) }));
  }, [load]);

  const current = list?.find((p) => p.id === selected);
  const dirty = current ? current.title !== title || current.body !== body : title.trim() !== '' || body.trim() !== '';
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list ?? []).filter((p) => q === '' || p.title.toLowerCase().includes(q) || p.body.toLowerCase().includes(q));
  }, [list, query]);

  const pick = (p: SavedPrompt | undefined): void => {
    if (dirty && !window.confirm('Descartar as alterações não salvas?')) return;
    setSelected(p?.id ?? 'new');
    setTitle(p?.title ?? '');
    setBody(p?.body ?? '');
    setMsg(undefined);
  };

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setMsg(undefined);
    try {
      await fn();
    } catch (e) {
      setMsg({ kind: 'err', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const saved = await daemon.call('prompts.save', { ...(current && { id: current.id }), title, body });
      await load(saved.id);
      setMsg({ kind: 'ok', text: 'Prompt salvo.' });
    });

  const remove = () =>
    run(async () => {
      if (!current || !window.confirm(`Excluir o prompt "${current.title}"?`)) return;
      await daemon.call('prompts.delete', { id: current.id });
      await load();
    });

  const copy = () =>
    run(async () => {
      await navigator.clipboard.writeText(body);
      setMsg({ kind: 'ok', text: 'Copiado.' });
    });

  const newTeam = () =>
    run(async () => {
      if (!current || !active) return;
      const pane = await daemon.call('team.create', { projectId: active, promptId: current.id, agent });
      setOpen(false);
      focusPane(active, pane.id);
    });

  return (
    <div className="modal-backdrop" onPointerDown={() => setOpen(false)}>
      <div className="modal prompts" onPointerDown={(e) => e.stopPropagation()}>
        <h2>Prompts</h2>
        <div className="pr-layout">
          <div className="pr-list">
            <input placeholder="Buscar…" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className={`pr-item${selected === 'new' ? ' active' : ''}`} onClick={() => pick(undefined)}>
              + Novo prompt
            </button>
            {!list && <p className="muted">Carregando…</p>}
            {shown.map((p) => (
              <button key={p.id} className={`pr-item${p.id === selected ? ' active' : ''}`} onClick={() => pick(p)} title={p.title}>
                {p.title}
              </button>
            ))}
            {list && list.length === 0 && <p className="muted">Nenhum prompt salvo ainda.</p>}
          </div>
          <div className="pr-edit">
            <input placeholder="Nome (ex.: Revisão de PRs — time de código)" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
            <textarea placeholder="Texto do prompt" value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="pr-actions">
              <button className="primary" disabled={busy || !dirty || title.trim() === '' || body.trim() === ''} onClick={() => void save()}>
                Salvar
              </button>
              <button disabled={busy || body.trim() === ''} onClick={() => void copy()}>
                Copiar
              </button>
              {current && (
                <button className="danger" disabled={busy} onClick={() => void remove()}>
                  Excluir
                </button>
              )}
              <span className="ag-spacer" />
              {current && active && (
                <>
                  <select value={agent} onChange={(e) => setAgent(e.target.value as AgentId)} title="CLI do líder de time">
                    {AGENTS.map((a) => (
                      <option key={a} value={a}>
                        {AGENT_NAME[a]}
                      </option>
                    ))}
                  </select>
                  <button
                    disabled={busy || dirty}
                    title={dirty ? 'Salve antes de usar' : 'Cria um líder de time neste projeto e manda este prompt como primeira mensagem'}
                    onClick={() => void newTeam()}
                  >
                    Novo time com este prompt
                  </button>
                </>
              )}
            </div>
            {msg && <small className={msg.kind === 'err' ? 'warn' : 'muted'}>{msg.text}</small>}
          </div>
        </div>
        <div className="ag-actions">
          <button onClick={() => setOpen(false)}>Fechar</button>
        </div>
      </div>
    </div>
  );
}
