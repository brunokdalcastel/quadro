import { describe, expect, it } from 'vitest';
import { transcriptToMarkdown } from '../../../shared/exportMarkdown.js';
import type { AgentEvent, ReceiptCommand } from '../../../shared/types.js';
import { fromStored, reduce, storedToEvent } from './transcriptModel.js';
import { exitLabel, formatDuration, receiptTitle } from './items/Receipt.js';

const cmd: ReceiptCommand = { paneId: 'p1', paneNumber: 7, itemId: 'i1', seq: 4, command: 'npm test', ok: false, exitCode: 1, durationMs: 12_000, tail: 'FAIL', test: true };
const event: Extract<AgentEvent, { type: 'receipt' }> = { type: 'receipt', commands: [cmd], failed: 1, more: 2, suspicious: [{ rule: 'testes', paths: ['tests/a.test.ts'], paneNumber: 7 }] };

describe('receipt item', () => {
  it('reduces to an item and survives the stored round trip', () => {
    const [item] = reduce([], event, 1, 9);
    expect(item).toMatchObject({ kind: 'receipt', failed: 1, more: 2, seq: 9 });
    const back = storedToEvent({ seq: 9, ts: 1, kind: 'receipt', text: 'x', meta: { commands: [cmd, { bad: true }], failed: 1, more: 2, suspicious: event.suspicious } });
    expect(back).toEqual(event);
    expect(fromStored([{ seq: 9, ts: 1, kind: 'receipt', text: 'x', meta: { commands: [cmd], failed: 0, more: 0 } }])[0]).toMatchObject({ kind: 'receipt', suspicious: [] });
  });

  it('formats the labels', () => {
    expect(receiptTitle(3, 1)).toBe('Recibo: 3 comandos, 1 falhou');
    expect(receiptTitle(1, 0)).toBe('Recibo: 1 comando');
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(12_000)).toBe('12 s');
    expect(formatDuration(65_000)).toBe('1 min 5 s');
    expect(exitLabel({ ok: false, exitCode: 3 })).toBe('saída 3');
    expect(exitLabel({ ok: true })).toBe('ok');
  });

  it('is exported as a list', () => {
    const md = transcriptToMarkdown(
      { pane: 'p', number: 1, agent: 'claude', project: 'x', exportedAt: 0 },
      [{ seq: 1, kind: 'receipt', text: 'Recibo: 3 comandos, 1 falhou · verde suspeito', ts: 0, meta: { commands: [cmd], failed: 1, more: 2, suspicious: event.suspicious } }],
    );
    expect(md).toContain('**Recibo: 3 comandos, 1 falhou**');
    expect(md).toContain('- `npm test` — saída 1 · painel 7 · 12 s');
    expect(md).toContain('- … e mais 2');
    expect(md).toContain('verde suspeito');
  });
});
