import type { MessageFrom } from '../../../../shared/types.js';
import { AgentIcon } from '../../../components/AgentIcon.js';

/** Header of a message another agent sent (§C: the receiving pane must not show it as the user's). */
function FromHeader({ from, onPane }: { from: MessageFrom; onPane?: ((paneId: string) => void) | undefined }) {
  if (from.role === 'coordinator') {
    return (
      <div className="ag-from-head">
        <AgentIcon agent={from.agent} size={12} />
        <span>Mensagem do Coordenador</span>
      </div>
    );
  }
  return (
    <div className="ag-from-head">
      <span>Mensagem do líder de time</span>
      <button type="button" className="ag-lead-chip" title={from.title} onClick={() => onPane?.(from.paneId)}>
        <AgentIcon agent={from.agent} size={12} />
        {from.number}
      </button>
      <span className="ag-from-title">{from.title}</span>
    </div>
  );
}

export function UserMessage({
  text,
  thumbs,
  from,
  onPane,
}: {
  text: string;
  thumbs?: string[] | undefined;
  from?: MessageFrom | undefined;
  onPane?: ((paneId: string) => void) | undefined;
}) {
  return (
    <div className={from ? 'ag-item ag-user ag-from' : 'ag-item ag-user'}>
      {from && <FromHeader from={from} onPane={onPane} />}
      {thumbs && thumbs.length > 0 && (
        <div className="ag-thumbs">
          {thumbs.map((src, i) => (
            <img key={i} src={src} alt={`imagem anexada ${i + 1}`} />
          ))}
        </div>
      )}
      {text}
    </div>
  );
}
