import { describe, expect, it } from 'vitest';
import { HANDOFF_INSTRUCTION, parseHandoff } from './handoff.js';

describe('parseHandoff', () => {
  it('reads the English block at the end', () => {
    const h = parseHandoff(
      ['Fixed the login.', '', '## Handoff', 'Status: done', 'Delivered: src/login.ts and its test', 'Decisions:', '- kept the old API, callers depend on it', 'Questions:', '- none'].join('\n'),
    );
    expect(h).toEqual({ status: 'done', delivered: 'src/login.ts and its test', decisions: ['kept the old API, callers depend on it'], questions: [] });
  });
  it('accepts Portuguese labels, other case and extra spaces', () => {
    const h = parseHandoff(['##  HANDOFF', '  status :  Parcial', 'Entregue: metade', 'DECISÕES:', '* usar zod', 'Dúvidas:', '- posso apagar o arquivo antigo?'].join('\n'));
    expect(h).toEqual({ status: 'partial', delivered: 'metade', decisions: ['usar zod'], questions: ['posso apagar o arquivo antigo?'] });
  });
  it('takes the last block and stops at the next heading', () => {
    const t = ['## Handoff', 'Status: blocked', '', 'retrying', '## Handoff', 'Status: blocked | partial', 'Delivered:', 'nothing yet', '## Notes', 'Decisions:', '- ignored'].join('\n');
    expect(parseHandoff(t)).toEqual({ status: 'blocked', delivered: 'nothing yet', decisions: [], questions: [] });
  });
  it('undefined without a block or a valid status', () => {
    expect(parseHandoff('All done!')).toBeUndefined();
    expect(parseHandoff('## Handoff\nStatus: maybe\nDelivered: x')).toBeUndefined();
  });
  it('the instruction itself is a valid example only after filling it', () => {
    expect(HANDOFF_INSTRUCTION).toContain('Status: done | partial | blocked');
  });
});
