import type { Criterion } from '../../shared/teamCharter.js';
import type { ReceiptCommand, ReceiptCriterion } from '../../shared/types.js';
import { isTestCommand } from './commandLog.js';

/**
 * State of the charter's done criteria in one lead turn (0.10, G4). Pure. A command criterion is decided by the last
 * command of the window that matches it (same prefix rule as the test commands): exit 0 proves it, anything else
 * fails it. With a protected-path edit in the turn, "provado" becomes "provado, mas suspeito".
 */
export function criteriaState(criteria: readonly Criterion[], commands: readonly ReceiptCommand[], suspicious: boolean, checked: ReadonlySet<string>): ReceiptCriterion[] {
  return criteria.map((c) => {
    if (c.kind === 'check') return { kind: 'check', text: c.text, state: checked.has(c.text) ? 'conferido' : 'conferir' };
    const last = [...commands].reverse().find((x) => isTestCommand(x.command, [c.command]));
    if (!last) return { kind: 'command', text: c.command, state: 'não rodou' };
    const ok = last.ok && (last.exitCode === undefined || last.exitCode === 0);
    return {
      kind: 'command',
      text: c.command,
      state: ok ? (suspicious ? 'provado, mas suspeito' : 'provado') : 'falhou',
      paneNumber: last.paneNumber,
      ...(last.exitCode !== undefined && { exitCode: last.exitCode }),
    };
  });
}
