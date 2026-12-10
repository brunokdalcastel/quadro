import type { ReceiptCommand, ReceiptSuspicious } from '../../../../shared/types.js';

/** "12 s", "850 ms", "1 min 5 s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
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
  onOpen,
}: {
  commands: ReceiptCommand[];
  failed: number;
  more: number;
  suspicious: ReceiptSuspicious[];
  onOpen?: (paneId: string, seq: number | undefined) => void;
}) {
  const total = commands.length + more;
  return (
    <details className="ag-item ag-receipt" data-testid="receipt">
      <summary>
        <span className="ag-receipt-title">{receiptTitle(total, failed)}</span>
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
