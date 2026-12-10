import type { AgentId, ContextProfile } from '../../../shared/types.js';

export const CONTEXT_LABEL: Record<ContextProfile, string> = { full: 'Contexto: completo', lean: 'Contexto: enxuto' };

/** Tooltip of the context control: what the lean profile removes, and that Antigravity ignores it. */
export function contextTitle(agent: AgentId, locked: boolean): string {
  if (locked) return 'Espere o agente terminar para trocar';
  if (agent === 'antigravity') return 'Sem efeito no Antigravity: ele sempre carrega os MCPs do usuário';
  return 'Enxuto: sem skills e sem os MCPs do usuário (o MCP do Quadro continua). Reinicia o agente e retoma a conversa';
}

/** Text of the "/" menu when it has nothing to show. */
export function emptySlashMenuText(agent: AgentId, context: ContextProfile): string | undefined {
  if (agent === 'claude' && context === 'lean') return 'Painel enxuto: sem skills. Troque para completo no menu do painel.';
  return undefined;
}
