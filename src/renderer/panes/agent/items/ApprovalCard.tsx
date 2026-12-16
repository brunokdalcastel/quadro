import type { ApprovalAction, Decision } from '../../../../shared/types.js';
import { Capped } from './Capped.js';

interface Props {
  title: string;
  detail: string;
  /** Extra answers the daemon offers (connector calls: "allow always"). */
  actions?: ApprovalAction[];
  decision: Decision | undefined;
  /** True while the daemon still waits for an answer. */
  pending: boolean;
  onDecide: (d: Decision) => void;
}

const DECIDED: Record<Decision, string> = { allow: 'Permitido', allow_always: 'Permitido (sempre liberado)', deny: 'Negado' };

export function ApprovalCard({ title, detail, actions, decision, pending, onDecide }: Props) {
  return (
    <div className={`ag-item ag-approval${pending ? ' pending' : ''}`}>
      <strong>{title}</strong>
      <Capped text={detail} />
      {decision ? (
        <small>{DECIDED[decision]}</small>
      ) : pending ? (
        <div className="ag-actions">
          <button className="primary" data-testid="approval-allow" onClick={() => onDecide('allow')}>
            Permitir
          </button>
          {actions?.includes('allow_always') && (
            <button data-testid="approval-allow-always" onClick={() => onDecide('allow_always')}>
              Sempre liberar esta ferramenta
            </button>
          )}
          <button onClick={() => onDecide('deny')}>Negar</button>
        </div>
      ) : (
        <small>Sem resposta (expirou)</small>
      )}
    </div>
  );
}
