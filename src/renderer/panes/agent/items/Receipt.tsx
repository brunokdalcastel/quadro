import type { ReceiptCommand, ReceiptCriterion, ReceiptSuspicious } from '../../../../shared/types.js';
import { criteriaLine } from '../../../../shared/criteria.js';

/** "12 s", "850 ms", "1 min 5 s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Color of a criterion line: proved, failed or still open. */
export function criterionTone(state: ReceiptCriterion['state']): 'ok' | 'fail' | 'open' {
  if (state === 'provado' || state === 'conferido') return 'ok';
  if (state === 'falhou' || state === 'provado, mas suspeito') return 'fail';
  return 'open';
}

/** "3 comandos, 1 falhou". */
export function receiptTitle(total: number, failed: number): string {
  return `Recibo: ${total} ${total === 1 ? 'comando' : 'comandos'}${failed > 0 ? `, ${failed} falhou` : ''}`;
}

/** What the command exited with, for the line under it. */
export function exitLabel(c: Pick<ReceiptCommand, 'ok' | 'exitCode'>): string {
  if (c.exitCode !== undefined) return `saída ${c.exitCode}`;
  return c.ok ? 'ok' : 'falhou';
}

/**
 * The commands the team ran during the lead's turn, below its answer (M4). Collapsed it is one line; open it lists
 * each command with its exit code and the tail of its output. A click on a command opens it in its pane.
 */
export function Receipt({
  commands,
  failed,
  more,
  suspicious,
  criteria = [],
  checks,
  onOpen,
}: {
  commands: ReceiptCommand[];
  failed: number;
  more: number;
  suspicious: ReceiptSuspicious[];
  criteria?: ReceiptCriterion[];
  checks?: { checked: ReadonlySet<string>; check(text: string, checked: boolean): void };
  onOpen?: (paneId: string, seq: number | undefined) => void;
}) {
  const total = commands.length + more;
  // Check criteria follow what is marked now; command criteria stay as this turn's receipt decided them.
  const shown = criteria.map((c) => (c.kind === 'check' && checks ? { ...c, state: checks.checked.has(c.text) ? ('conferido' as const) : ('conferir' as const) } : c));
  return (
    <details className="ag-item ag-receipt" data-testid="receipt">
      <summary>
        <span className="ag-receipt-title">{receiptTitle(total, failed)}</span>
        {shown.length > 0 && (
          <span className="ag-receipt-chip ag-receipt-criteria" data-testid="receipt-criteria">
            {criteriaLine(shown)}
          </span>
        )}
        {suspicious.length > 0 && (
          <span className="ag-receipt-chip" data-testid="receipt-suspicious" title={suspicious.map((s) => `worker ${s.paneNumber} editou ${s.paths.join(', ')} (regra ${s.rule})`).join('\n')}>
            verde suspeito
          </span>
        )}
      </summary>
      {suspicious.length > 0 && (
        <p className="ag-receipt-warn">
          Um worker editou caminho protegido neste turno: {suspicious.map((s) => `#${s.paneNumber} (${s.rule}: ${s.paths.slice(0, 3).join(', ')}${s.paths.length > 3 ? '…' : ''})`).join('; ')}. Um teste verde pode ter sido ajustado.
        </p>
      )}
      {shown.length > 0 && (
        <ul className="ag-receipt-list ag-criteria-list">
          {shown.map((c) => (
            <li key={`${c.kind}:${c.text}`} className={`ag-criterion ${criterionTone(c.state)}`} data-testid="receipt-criterion">
              {c.kind === 'check' ? (
                <label className="field-check">
                  <input type="checkbox" checked={c.state === 'conferido'} disabled={!checks} onChange={(e) => checks?.check(c.text, e.target.checked)} />
                  {c.text}
                </label>
              ) : (
                <>
                  <code>{c.text}</code>
                  <span className="ag-receipt-meta">
                    {c.state}
                    {c.exitCode !== undefined ? ` · saída ${c.exitCode}` : ''}
                    {c.paneNumber !== undefined ? ` · painel ${c.paneNumber}` : ''}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <ul className="ag-receipt-list">
        {commands.map((c) => (
          <li key={`${c.paneId}:${c.itemId}`} className={c.ok ? 'ag-receipt-cmd' : 'ag-receipt-cmd ag-receipt-fail'} data-testid="receipt-command">
            <button type="button" className="ag-receipt-open" title="Abrir no painel do worker" onClick={() => onOpen?.(c.paneId, c.seq)}>
              <code>{c.command}</code>
            </button>
            <span className="ag-receipt-meta">
              {exitLabel(c)} · painel {c.paneNumber} · {formatDuration(c.durationMs)}
              {c.test ? ' · teste' : ''}
            </span>
            {c.tail !== '' && <pre className="ag-receipt-tail">{c.tail}</pre>}
          </li>
        ))}
      </ul>
      {more > 0 && <p className="ag-receipt-more">+ {more} {more === 1 ? 'comando' : 'comandos'} fora do limite</p>}
    </details>
  );
}
