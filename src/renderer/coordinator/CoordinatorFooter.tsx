import { useEffect, useState } from 'react';
import type { AgentId, Pane } from '../../shared/types.js';
import { AGENT_NAME, AgentIcon } from '../components/AgentIcon.js';
import { daemon } from '../daemon/client.js';
import { MODE_LABEL } from '../panes/agent/AgentChrome.js';
import { useStore } from '../state/store.js';
import type { TeamInfo } from '../../shared/protocol.js';
import { TeamLimitControl } from '../panes/agent/TeamLimitControl.js';
import { ContextSelect } from '../panes/agent/ContextSelect.js';
import { ContextMeter, type ContextFill } from '../panes/agent/ContextMeter.js';

type AgentData = Extract<Pane, { kind: 'agent' }>;
const IDS: AgentId[] = ['claude', 'codex', 'antigravity'];
const KIND_OF: Record<AgentId, 'claude' | 'codex' | 'agy'> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
const SEP = '\u0000';

/** CLI + model (one list, grouped by CLI) and permission mode of the coordinator; both go through agent.switch. */
export function CoordinatorFooter({
  pane,
  busy,
  team,
  context,
}: {
  pane: AgentData;
  busy: boolean;
  team?: { info: TeamInfo | undefined; reload: () => void };
  context?: ContextFill | undefined;
}) {
  const setError = useStore((s) => s.setError);
  const [catalog, setCatalog] = useState<Partial<Record<AgentId, string[]>>>({});
  const [found, setFound] = useState<Set<AgentId> | undefined>();
  const [saving, setSaving] = useState(false);
  const { agent, model, permissionMode } = pane.config;

  useEffect(() => {
    let live = true;
    void daemon
      .call('clis.status', {})
      .then((list) => live && setFound(new Set(IDS.filter((id) => list.some((c) => c.kind === KIND_OF[id] && c.found)))))
      .catch(() => live && setFound(new Set(IDS)));
    for (const id of IDS)
      void daemon
        .call('agent.models', { kind: KIND_OF[id] })
        .then((m) => live && setCatalog((c) => ({ ...c, [id]: m })))
        .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const switchTo = (next: { agent?: AgentId; model?: string; permissionMode?: string }): void => {
    setSaving(true);
    const a = next.agent ?? agent;
    const m = 'model' in next ? next.model : model;
    void daemon
      .call('agent.switch', {
        paneId: pane.id,
        agent: a,
        ...(m !== undefined && m !== '' && { model: m }),
        permissionMode: next.permissionMode ?? permissionMode,
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSaving(false));
  };

  const locked = busy || saving;
  const ids = IDS.filter((id) => id === agent || !found || found.has(id));
  return (
    <div className="ag-foot">
      <AgentIcon agent={agent} size={13} />
      <select
        className="ag-foot-select"
        value={`${agent}${SEP}${model ?? ''}`}
        disabled={locked}
        title={locked ? 'Espere o Coordenador terminar para trocar' : 'CLI e modelo (trocar de CLI começa uma sessão nova)'}
        onChange={(e) => {
          const [a, m = ''] = e.target.value.split(SEP) as [AgentId, string?];
          switchTo({ agent: a, model: m });
        }}
      >
        {ids.map((id) => {
          const list = catalog[id] ?? [];
          const models = id === agent && model !== undefined && !list.includes(model) ? [model, ...list] : list;
          return (
            <optgroup key={id} label={AGENT_NAME[id]}>
              <option value={`${id}${SEP}`}>{AGENT_NAME[id]} · modelo padrão</option>
              {models.map((m) => (
                <option key={m} value={`${id}${SEP}${m}`}>
                  {AGENT_NAME[id]} · {m}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      <span className="ag-foot-sep" />
      <select
        className="ag-foot-select"
        value={permissionMode}
        disabled={locked}
        title={locked ? 'Espere o Coordenador terminar para trocar' : 'Modo de permissão'}
        onChange={(e) => switchTo({ permissionMode: e.target.value })}
      >
        {Object.entries(MODE_LABEL).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
        {MODE_LABEL[permissionMode] === undefined && <option value={permissionMode}>{permissionMode}</option>}
      </select>
      <span className="ag-foot-sep" />
      <ContextSelect pane={pane} busy={busy} />
      {team && (
        <>
          <span className="ag-foot-sep" />
          <TeamLimitControl pane={pane} info={team.info} onChange={team.reload} />
        </>
      )}
      {context && (
        <>
          <span className="ag-head-spacer" />
          <ContextMeter context={context} />
        </>
      )}
    </div>
  );
}
