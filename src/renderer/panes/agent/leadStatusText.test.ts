import { describe, expect, it } from 'vitest';
import type { LeadEvent } from '../../../shared/types.js';
import { leadPanes, leadSummary } from './leadStatusText.js';

const ev = (n: number, kind: LeadEvent['kind']): LeadEvent => ({ paneId: `p${n}`, number: n, title: `T${n}`, agent: 'codex', kind, ts: 0 });

describe('leadStatusText', () => {
  it('summarizes in one line with the remainder', () => {
    expect(leadSummary([ev(3, 'turn'), ev(5, 'approval')], 2)).toBe('painel 3 concluiu o turno · painel 5 aguarda aprovação · +2 eventos');
    expect(leadSummary([ev(1, 'error')], 0)).toBe('painel 1 parou com erro');
  });

  it('lists each pane once, in order', () => {
    expect(leadPanes([ev(3, 'turn'), ev(5, 'approval'), ev(3, 'exited')]).map((p) => p.number)).toEqual([3, 5]);
  });
});
