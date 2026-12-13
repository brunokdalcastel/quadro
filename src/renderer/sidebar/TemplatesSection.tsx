import { useState } from 'react';
import type { TeamTemplate } from '../../shared/teamTemplates.js';
import { AgentIcon } from '../components/AgentIcon.js';
import { Icon } from '../components/Icon.js';
import { useStore } from '../state/store.js';

const OPEN_KEY = 'quadro.explorer.templatesOpen';

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

/** "1 agente" / "3 agentes": the lead plus its workers. */
export function agentCount(t: Pick<TeamTemplate, 'workers'>): string {
  const n = t.workers.length + 1;
  return n === 1 ? '1 agente' : `${n} agentes`;
}

function TemplateRow({ projectId, t }: { projectId: string; t: TeamTemplate }) {
  const createFromTemplate = useStore((s) => s.createFromTemplate);
  const deleteTemplate = useStore((s) => s.deleteTemplate);
  const setTemplateDialog = useStore((s) => s.setTemplateDialog);
  const setTeamWizard = useStore((s) => s.setTeamWizard);
  const [confirming, setConfirming] = useState(false);
  const [creating, setCreating] = useState(false);
  const create = (): void => {
    if (creating) return;
    setCreating(true);
    void createFromTemplate(projectId, t.id).finally(() => setCreating(false));
  };
  return (
    <div className="ex-row tpl-row" data-testid="template-row" title={`Novo time a partir de "${t.name}" (${agentCount(t)})`} onClick={create}>
      <span className="ex-chevron-space" />
      <AgentIcon agent={t.lead.agent} size={13} />
      <span className="ex-title">{t.name}</span>
      {confirming ? (
        <span className="ex-confirm" onClick={(e) => e.stopPropagation()}>
          Apagar?
          <button className="ex-yes" onClick={() => void deleteTemplate(t.id)}>
            Sim
          </button>
          <button onClick={() => setConfirming(false)}>Não</button>
        </span>
      ) : (
        <>
          <span className="ex-num">{agentCount(t)}</span>
          <span className="ex-actions" onClick={(e) => e.stopPropagation()}>
            <button className="ex-act" title="Novo time a partir deste modelo" disabled={creating} onClick={create}>
              <Icon name="plus" size={13} />
            </button>
            <button className="ex-act" title={t.charter ? 'Editar ficha' : 'Criar ficha (meta, critério de pronto, papéis e limites)'} onClick={() => setTeamWizard({ mode: 'template', projectId, templateId: t.id })}>
              <Icon name="bookmark" size={13} />
            </button>
            <button className="ex-act" title="Renomear" onClick={() => setTemplateDialog({ mode: 'rename', templateId: t.id, name: t.name })}>
              <Icon name="pencil" size={13} />
            </button>
            <button className="ex-act" title="Apagar o modelo" onClick={() => setConfirming(true)}>
              <Icon name="close" size={13} />
            </button>
          </span>
        </>
      )}
    </div>
  );
}

/** Saved team templates, below the teams of the explorer (C4). */
export function TemplatesSection({ projectId }: { projectId: string }) {
  const templates = useStore((s) => s.templates);
  const [open, setOpen] = useState(readOpen);
  const toggle = (): void => {
    setOpen(!open);
    try {
      localStorage.setItem(OPEN_KEY, open ? '0' : '1');
    } catch {
      /* storage unavailable */
    }
  };
  return (
    <div className="tpl-section" data-testid="templates-section">
      <button className="tpl-head" onClick={toggle} aria-expanded={open}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
        <span>Modelos de time</span>
        <span className="ex-count">{templates.length}</span>
      </button>
      {open && (
        <div className="tpl-list">
          {templates.map((t) => (
            <TemplateRow key={t.id} projectId={projectId} t={t} />
          ))}
          {templates.length === 0 && (
            <p className="tpl-empty">
              Nenhum modelo ainda. Use <Icon name="bookmark" size={12} /> no cabeçalho de um líder para salvar o time.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
