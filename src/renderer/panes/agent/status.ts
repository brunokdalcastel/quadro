import type { AgentStatus } from '../../../shared/types.js';

export const STATUS_LABEL: Record<AgentStatus, string> = {
  starting: 'iniciando',
  idle: 'ocioso',
  working: 'trabalhando',
  awaiting_approval: 'aguardando aprovação',
  error: 'erro',
  exited: 'encerrado',
};

export type Dot = 'busy' | 'warn' | 'ok' | 'off';

export function statusDot(status: AgentStatus): Dot {
  if (status === 'working' || status === 'starting') return 'busy';
  if (status === 'awaiting_approval') return 'warn';
  if (status === 'idle') return 'ok';
  return 'off';
}
