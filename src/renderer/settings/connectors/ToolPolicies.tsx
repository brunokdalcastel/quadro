import { useState } from 'react';
import { defaultPolicy, type ConnectorListItem, type ToolPolicyValue } from '../../../shared/connectors.js';
import { daemon } from '../../daemon/client.js';

const LABEL: Record<ToolPolicyValue, string> = { allow: 'Sempre liberar', ask: 'Sempre perguntar', block: 'Bloquear' };
const firstLine = (s: string | undefined): string => (s ?? '').split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';

/** The connector's tools (from the last start) with the user's choice for each one. */
export function ToolPolicies({ connector }: { connector: ConnectorListItem }) {
  const [error, setError] = useState<string | undefined>();
  const tools = connector.toolsCache;
  if (!tools) return <p className="rules-note">As ferramentas aparecem depois que o conector liga uma vez: clique em Testar.</p>;
  if (tools.length === 0) return <p className="rules-note">O servidor não oferece nenhuma ferramenta.</p>;

  const change = (tool: string, policy: ToolPolicyValue): void => {
    setError(undefined);
    daemon.call('connectors.setPolicy', { id: connector.id, tool, policy }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <div className="cn-tools">
      <table>
        <thead>
          <tr>
            <th>Ferramenta</th>
            <th>Só leitura</th>
            <th>Quando um agente chama</th>
          </tr>
        </thead>
        <tbody>
          {tools.map((t) => {
            const p = connector.toolPolicies[t.name] ?? defaultPolicy(t.annotations);
            return (
              <tr key={t.name} data-testid="tool-policy" data-tool={t.name}>
                <td>
                  <code>{t.name}</code>
                  {firstLine(t.description) && <span className="cn-tool-desc">{firstLine(t.description)}</span>}
                </td>
                <td>{t.annotations?.readOnlyHint === true ? 'sim' : '—'}</td>
                <td>
                  <select value={p.policy} onChange={(e) => change(t.name, e.target.value as ToolPolicyValue)} aria-label={`Política de ${t.name}`}>
                    {(Object.keys(LABEL) as ToolPolicyValue[]).map((v) => (
                      <option key={v} value={v}>
                        {LABEL[v]}
                      </option>
                    ))}
                  </select>
                  {!p.explicit && <span className="rules-chip">padrão</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error && <p className="rules-error">{error}</p>}
    </div>
  );
}
