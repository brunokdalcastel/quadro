import type { LeadEvent, LeadEventKind } from './types.js';

const VERB: Record<LeadEventKind, string> = {
  turn: 'concluiu o turno',
  interrupted: 'foi interrompido',
  approval: 'aguarda aprovação',
  error: 'parou com erro',
  exited: 'encerrado',
  quota: 'atingiu o limite de uso do CLI',
  held: 'foi pausado pelo limite de cota',
};

/** One short line per lead for the collapsed item: "painel 3 concluiu o turno · painel 5 aguarda aprovação · +2". */
export function leadSummary(events: LeadEvent[], more: number): string {
  const parts = events.map((e) => `painel ${e.number} ${VERB[e.kind]}`);
  if (more > 0) parts.push(`+${more} eventos`);
  return parts.join(' · ');
}
