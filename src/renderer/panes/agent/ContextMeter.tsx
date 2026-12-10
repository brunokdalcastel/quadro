import { useState } from 'react';
import { contextLabel, contextLevel, contextTitle } from '../../../shared/contextMeter.js';

export interface ContextFill {
  used: number;
  size?: number | undefined;
}

/** "Contexto 62%" (or "52 mil tokens" without a known window), colored by level: gray, amber from 70%, red from 90%. */
export function ContextMeter({ context }: { context: ContextFill | undefined }) {
  if (!context) return null;
  const { level } = contextLevel(context.used, context.size);
  return (
    <span className={`ag-ctx ag-ctx-${level}`} data-testid="context-meter" data-level={level} title={`Contexto da conversa: ${contextTitle(context.used, context.size)}`}>
      {contextLabel(context.used, context.size)}
    </span>
  );
}

/** Conversations whose hint was closed, per pane (survives the pane remounting). */
const dismissed = new Map<string, string>();

/**
 * Hint shown once per conversation when the context crosses 70%: closing it hides it until the next conversation
 * (a cleared conversation starts a new session).
 */
export function ContextHint({ paneId, sessionId, context, action }: { paneId: string; sessionId: string | undefined; context: ContextFill | undefined; action: string }) {
  const key = sessionId ?? '';
  const [closed, setClosed] = useState<string | undefined>(dismissed.get(paneId));
  if (!context || closed === key) return null;
  const { level } = contextLevel(context.used, context.size);
  if (level === 'ok') return null;
  const close = (): void => {
    dismissed.set(paneId, key);
    setClosed(key);
  };
  return (
    <div className="ag-ctx-hint" data-testid="context-hint" onPointerDown={(e) => e.stopPropagation()}>
      <span>
        {contextLabel(context.used, context.size)}: {action} libera espaço.
      </span>
      <button className="ag-icon-btn" title="Fechar" data-testid="context-hint-close" onClick={close}>
        ×
      </button>
    </div>
  );
}
