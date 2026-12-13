import { useEffect, useState } from 'react';
import type { AgentId } from '../../shared/types.js';
import type { TeamCharter } from '../../shared/teamCharter.js';
import { TOPOLOGY_LABELS, type WizardStep } from '../../shared/pillars.js';
import { daemon } from '../daemon/client.js';
import { useStore, type TeamWizardOpen } from '../state/store.js';
import {
  addCriterion,
  applyAnswers,
  buildCharter,
  DONT_SUGGESTIONS,
  initialWizard,
  removeAt,
  stepError,
  toggleDont,
  updateRole,
  WIZARD_STEPS,
  type WizardState,
} from './wizardModel.js';

const AGENTS: { id: AgentId; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
];
const ROLE_LABEL = { implementer: 'implementador', reviewer: 'revisor', investigator: 'investigador' } as const;
const MEMORY_LABEL = { none: 'Nada', facts: 'Só os fatos', 'facts+decisions': 'Fatos e decisões' } as const;
const ISOLATE_LABEL = { auto: 'Automático (a partir do 2º implementador)', always: 'Sempre', never: 'Nunca' } as const;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const asStep = (n: number | undefined): WizardStep | undefined => (n !== undefined && n >= 1 && n <= 5 ? (n as WizardStep) : undefined);

/** Guided team wizard (0.10, G2): 5 steps that fill the team charter, one or two pillars per step. */
export function TeamWizard({ open }: { open: TeamWizardOpen }) {
  const close = useStore((s) => s.setTeamWizard);
  const setError = useStore((s) => s.setError);
  const focusPane = useStore((s) => s.focusPane);
  const templates = useStore((s) => s.templates);
  const [state, setState] = useState<WizardState | undefined>();
  const [lead, setLead] = useState<AgentId>('claude');
  const [model, setModel] = useState('');
  const [title, setTitle] = useState('Time guiado');
  const [prompt, setPrompt] = useState('');
  const [saveAs, setSaveAs] = useState('');
  const [newCheck, setNewCheck] = useState('');
  const [newCommand, setNewCommand] = useState('');
  const [newDont, setNewDont] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      const rules = await daemon.call('rules.get', { projectId: open.projectId }).catch(() => undefined);
      const testCommands = rules?.effective.testCommands ?? [];
      let charter: TeamCharter | undefined;
      if (open.mode === 'edit') charter = (await daemon.call('team.getCharter', { paneId: open.paneId }).catch(() => undefined))?.charter ?? undefined;
      if (open.mode === 'template') charter = templates.find((t) => t.id === open.templateId)?.charter;
      const step = open.mode === 'new' ? undefined : asStep(open.step);
      if (alive) setState(initialWizard({ charter, testCommands, ...(step && { step }), lead }));
    };
    void load();
    return () => {
      alive = false;
    };
    // Loads once per opening; `lead` only seeds the reviewer's CLI of a new charter.
  }, [open]);

  if (!state) return null;
  const d = state.draft;
  const set = (patch: Partial<WizardState['draft']>): void => setState({ ...state, draft: { ...d, ...patch } });
  const go = (step: WizardStep): void => {
    if (step > state.step) {
      const err = stepError(d, state.step);
      if (err) {
        setProblem(err);
        return;
      }
    }
    setProblem(undefined);
    setState({ ...state, step });
  };

  const finish = async (create: boolean, template: boolean): Promise<void> => {
    const err = stepError(d, 1);
    const built = err === undefined ? buildCharter(d) : { error: err, step: 1 as WizardStep };
    if ('error' in built) {
      setState({ ...state, step: built.step });
      setProblem(built.error);
      return;
    }
    setBusy(true);
    try {
      if (open.mode === 'edit') await daemon.call('team.setCharter', { paneId: open.paneId, charter: built.charter });
      else if (open.mode === 'template') await daemon.call('team.setTemplateCharter', { id: open.templateId, charter: built.charter });
      else if (create || template) {
        const m = model.trim();
        const p = prompt.trim();
        const name = saveAs.trim() || title.trim();
        const r = await daemon.call('team.createGuided', {
          projectId: open.projectId,
          agent: lead,
          title: title.trim() || 'Time guiado',
          charter: built.charter,
          ...(m !== '' && { model: m }),
          ...(p !== '' && { prompt: p }),
          ...(template && { saveAs: name }),
        });
        focusPane(open.projectId, r.pane.id);
      }
      close(null);
    } catch (e) {
      setProblem(errMsg(e));
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const heading = open.mode === 'new' ? 'Novo time guiado' : open.mode === 'edit' ? 'Ficha do time' : 'Ficha do modelo';
  const last = state.step === 5;
  return (
    <div className="modal-backdrop" onPointerDown={() => close(null)}>
      <div className="modal wizard" data-testid="team-wizard" onPointerDown={(e) => e.stopPropagation()}>
        <h2>{heading}</h2>
        <div className="wz-steps">
          {WIZARD_STEPS.map((s) => (
            <button key={s.step} className={`wz-step${s.step === state.step ? ' on' : ''}`} title={s.pillars} onClick={() => go(s.step)}>
              {s.step}. {s.title}
            </button>
          ))}
        </div>
        <div className="wz-body">
          {state.step === 1 && (
            <>
              <label className="field">
                Meta do time
                <textarea rows={3} value={d.goal} maxLength={2000} placeholder="O que o time precisa entregar, em uma ou duas frases" onChange={(e) => set({ goal: e.target.value })} />
              </label>
              <div className="field">
                Critério de pronto
                <span className="muted">Comando: o recibo confere o código de saída. Marcação: você marca à mão.</span>
                {d.done.map((c, i) => (
                  <div key={i} className="wz-item">
                    <span className={`wz-kind ${c.kind}`}>{c.kind === 'command' ? 'comando' : 'marcação'}</span>
                    <span className="wz-text">{c.kind === 'command' ? c.command : c.text}</span>
                    <button className="wz-x" title="Tirar" onClick={() => set({ done: removeAt(d.done, i) })}>
                      ×
                    </button>
                  </div>
                ))}
                <div className="wz-add">
                  <input value={newCommand} placeholder="npm test" onChange={(e) => setNewCommand(e.target.value)} />
                  <button
                    onClick={() => {
                      setState({ ...state, draft: addCriterion(d, { kind: 'command', command: newCommand, expect: 'exit0' }) });
                      setNewCommand('');
                    }}
                  >
                    + comando
                  </button>
                </div>
                <div className="wz-add">
                  <input value={newCheck} placeholder="A tela de login abre sem erro" onChange={(e) => setNewCheck(e.target.value)} />
                  <button
                    onClick={() => {
                      setState({ ...state, draft: addCriterion(d, { kind: 'check', text: newCheck }) });
                      setNewCheck('');
                    }}
                  >
                    + marcação
                  </button>
                </div>
              </div>
            </>
          )}
          {state.step === 2 && (
            <>
              <div className="field">
                Não fazer
                {DONT_SUGGESTIONS.map((line) => (
                  <label key={line} className="field-check">
                    <input type="checkbox" checked={d.dont.includes(line)} onChange={() => setState({ ...state, draft: toggleDont(d, line) })} />
                    {line}
                  </label>
                ))}
                {d.dont
                  .filter((l) => !DONT_SUGGESTIONS.includes(l))
                  .map((line) => (
                    <div key={line} className="wz-item">
                      <span className="wz-text">{line}</span>
                      <button className="wz-x" title="Tirar" onClick={() => setState({ ...state, draft: toggleDont(d, line) })}>
                        ×
                      </button>
                    </div>
                  ))}
                <div className="wz-add">
                  <input value={newDont} placeholder="Outra regra" onChange={(e) => setNewDont(e.target.value)} />
                  <button
                    onClick={() => {
                      const line = newDont.trim();
                      if (line !== '' && !d.dont.includes(line)) setState({ ...state, draft: toggleDont(d, line) });
                      setNewDont('');
                    }}
                  >
                    + regra
                  </button>
                </div>
              </div>
              <label className="field">
                Formato da entrega
                <input value={d.deliverable} maxLength={500} placeholder="Ex.: PR em rascunho com resumo e como testar" onChange={(e) => set({ deliverable: e.target.value })} />
              </label>
            </>
          )}
          {state.step === 3 && (
            <>
              <div className="field">
                Três perguntas para sugerir a topologia
                {(
                  [
                    ['changesCode', 'A tarefa muda código?'],
                    ['independentParts', 'Tem partes independentes que podem andar ao mesmo tempo?'],
                    ['secondOpinion', 'Quer uma segunda opinião (revisor de outra CLI)?'],
                  ] as const
                ).map(([key, q]) => (
                  <label key={key} className="field-check">
                    <input type="checkbox" checked={d.answers[key]} onChange={(e) => setState({ ...state, draft: applyAnswers(d, { ...d.answers, [key]: e.target.checked }, lead) })} />
                    {q}
                  </label>
                ))}
                <span className="wz-reason">
                  {TOPOLOGY_LABELS[d.topology]}. {d.reason}
                </span>
              </div>
              <div className="field">
                Papéis
                {d.roles.map((r, i) => (
                  <div key={r.id} className="wz-role">
                    <div className="wz-role-head">
                      <strong>{r.title}</strong>
                      <span className="muted">{ROLE_LABEL[r.workerRole]}</span>
                      <select value={r.agent ?? ''} title="CLI do papel" onChange={(e) => setState({ ...state, draft: updateRole(d, i, e.target.value === '' ? { agent: undefined } : { agent: e.target.value as AgentId }) })}>
                        <option value="">CLI que o líder escolher</option>
                        {AGENTS.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                      <input className="wz-model" value={r.model ?? ''} placeholder="modelo" title="Modelo (opcional)" onChange={(e) => setState({ ...state, draft: updateRole(d, i, { model: e.target.value }) })} />
                    </div>
                    <input value={r.input} placeholder="Recebe" title="O que o papel recebe" onChange={(e) => setState({ ...state, draft: updateRole(d, i, { input: e.target.value }) })} />
                    <input value={r.output} placeholder="Entrega" title="O que o papel entrega" onChange={(e) => setState({ ...state, draft: updateRole(d, i, { output: e.target.value }) })} />
                  </div>
                ))}
              </div>
            </>
          )}
          {state.step === 4 && (
            <>
              <label className="field">
                O que os workers recebem da memória do projeto
                <select value={d.memory} onChange={(e) => set({ memory: e.target.value as WizardState['draft']['memory'] })}>
                  {Object.entries(MEMORY_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Workers trabalhando ao mesmo tempo (no máximo)
                <input type="number" min={1} max={10} value={d.maxParallel} onChange={(e) => set({ maxParallel: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} />
              </label>
              <label className="field">
                Orçamento de tokens por tarefa (vazio = sem orçamento)
                <input value={d.tokenBudget} placeholder="200000" inputMode="numeric" onChange={(e) => set({ tokenBudget: e.target.value })} />
              </label>
              <label className="field">
                Isolamento dos implementadores (cópia do repositório)
                <select value={d.isolate} onChange={(e) => set({ isolate: e.target.value as WizardState['draft']['isolate'] })}>
                  {Object.entries(ISOLATE_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {state.step === 5 && (
            <>
              <div className="field">
                Revisão periódica do time
                <div className="wz-add">
                  a cada
                  <input type="number" min={1} max={200} value={d.everyTasks} onChange={(e) => set({ everyTasks: Math.max(1, Number(e.target.value) || 1) })} />
                  tarefas ou
                  <input type="number" min={1} max={365} value={d.everyDays} onChange={(e) => set({ everyDays: Math.max(1, Number(e.target.value) || 1) })} />
                  dias
                </div>
              </div>
              {open.mode === 'new' && (
                <>
                  <label className="field">
                    Nome do líder
                    <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
                  </label>
                  <div className="wz-add">
                    <select value={lead} onChange={(e) => setLead(e.target.value as AgentId)}>
                      {AGENTS.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                    <input value={model} placeholder="modelo (opcional)" onChange={(e) => setModel(e.target.value)} />
                  </div>
                  <label className="field">
                    Primeira mensagem ao líder (opcional)
                    <textarea rows={3} value={prompt} placeholder="Se vazio, o líder espera você escrever" onChange={(e) => setPrompt(e.target.value)} />
                  </label>
                  <label className="field">
                    Nome do modelo, se for salvar
                    <input value={saveAs} maxLength={200} placeholder={title} onChange={(e) => setSaveAs(e.target.value)} />
                  </label>
                </>
              )}
            </>
          )}
        </div>
        {problem && <p className="wz-problem">{problem}</p>}
        <div className="modal-actions">
          <button onClick={() => close(null)}>Cancelar</button>
          {state.step > 1 && <button onClick={() => go((state.step - 1) as WizardStep)}>Voltar</button>}
          {!last && (
            <button className={open.mode === 'new' ? 'primary' : ''} onClick={() => go((state.step + 1) as WizardStep)}>
              Avançar
            </button>
          )}
          {open.mode !== 'new' && (
            <button className="primary" disabled={busy} onClick={() => void finish(false, false)}>
              Salvar ficha
            </button>
          )}
          {open.mode === 'new' && last && (
            <>
              <button disabled={busy} onClick={() => void finish(false, true)} title="Cria o time e salva como modelo">
                Criar e salvar modelo
              </button>
              <button className="primary" disabled={busy} onClick={() => void finish(true, false)}>
                Criar time
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
