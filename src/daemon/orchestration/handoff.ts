/** Structured handoff at the end of a worker's turn (0.10, G3). Pure, no I/O. */

export type HandoffStatus = 'done' | 'partial' | 'blocked';

export interface Handoff {
  status: HandoffStatus;
  delivered: string;
  decisions: string[];
  questions: string[];
}

/** Fixed block in front of every worker's first instruction (English, like Quadro's other prompts). */
export const HANDOFF_INSTRUCTION = [
  '## Handoff (required)',
  'End your final message of every turn with this block, exactly these labels:',
  '```',
  '## Handoff',
  'Status: done | partial | blocked',
  'Delivered: <what you delivered and where>',
  'Decisions:',
  '- <decision and why>',
  'Questions:',
  '- <question for the lead>',
  '```',
  'Use "- none" when there are no decisions or questions.',
].join('\n');

const STATUS: Record<string, HandoffStatus> = {
  done: 'done',
  complete: 'done',
  completed: 'done',
  pronto: 'done',
  feito: 'done',
  concluido: 'done',
  'concluído': 'done',
  partial: 'partial',
  parcial: 'partial',
  blocked: 'blocked',
  bloqueado: 'blocked',
};

type Field = 'status' | 'delivered' | 'decisions' | 'questions';
const LABELS: Record<string, Field> = {
  status: 'status',
  estado: 'status',
  delivered: 'delivered',
  entregue: 'delivered',
  entrega: 'delivered',
  decisions: 'decisions',
  'decisões': 'decisions',
  decisoes: 'decisions',
  questions: 'questions',
  'dúvidas': 'questions',
  duvidas: 'questions',
  perguntas: 'questions',
};
const NONE = new Set(['none', 'nenhuma', 'nenhum', 'n/a', '-', '—', 'nada', 'no', 'não', 'nao']);

const HEADING = /^\s*#{1,6}\s*(handoff|passagem)\s*$|^\s*\*{0,2}(handoff|passagem)\*{0,2}\s*:?\s*$/i;
const LABEL = /^\s*[-*]?\s*\**([\p{L}]+)\**\s*:\s*(.*)$/u;

/** Parses the last handoff block of a worker's final message; undefined when there is none or it has no valid status. */
export function parseHandoff(text: string): Handoff | undefined {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (HEADING.test(lines[i] ?? '')) {
      start = i;
      break;
    }
  }
  if (start < 0) return undefined;
  const out: { status?: HandoffStatus; delivered: string[]; decisions: string[]; questions: string[] } = { delivered: [], decisions: [], questions: [] };
  let field: Field | undefined;
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('```')) continue;
    if (/^#{1,6}\s/.test(line)) break;
    const m = LABEL.exec(line);
    const label = m ? LABELS[(m[1] ?? '').toLowerCase()] : undefined;
    if (m && label) {
      field = label;
      const value = (m[2] ?? '').trim();
      if (label === 'status') {
        const word = value.toLowerCase().replace(/[*`.]/g, '').split(/[\s|/,]+/)[0] ?? '';
        const st = STATUS[word];
        if (st) out.status = st;
      } else if (value !== '') add(out, label, value);
      continue;
    }
    if (field && field !== 'status') add(out, field, line.replace(/^[-*•]\s*/, ''));
  }
  if (!out.status) return undefined;
  return { status: out.status, delivered: out.delivered.join('\n'), decisions: out.decisions, questions: out.questions };
}

function add(out: { delivered: string[]; decisions: string[]; questions: string[] }, field: Exclude<Field, 'status'>, value: string): void {
  const v = value.trim();
  if (v === '' || NONE.has(v.toLowerCase().replace(/[.]$/, ''))) return;
  out[field].push(v.slice(0, 1000));
}
