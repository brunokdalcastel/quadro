import type { Decision } from '../../../../shared/types.js';
import { Capped } from './Capped.js';

interface Props {
  title: string;
  detail: string;
  decision: Decision | undefined;
  /** True while the daemon still waits for an answer. */
  pending: boolean;
  onDecide: (d: Decision) => void;
}

export function ApprovalCard({ title, detail, decision, pending, onDecide }: Props) {
  return (
    <div className={`ag-item ag-approval${pending ? ' pending' : ''}`}>
      <strong>{title}</strong>
      <Capped text={detail} />
      {decision ? (
        <small>{decision === 'allow' ? 'Permitido' : 'Negado'}</small>
      ) : pending ? (
        <div className="ag-actions">
          <button className="primary" data-testid="approval-allow" onClick={() => onDecide('allow')}>
            Permitir
          </button>
          <button onClick={() => onDecide('deny')}>Negar</button>
        </div>
      ) : (
        <small>Sem resposta (expirou)</small>
      )}
    </div>
  );
}
