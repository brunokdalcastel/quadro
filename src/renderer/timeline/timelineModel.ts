import type { AgentId, ProjectEvent, ProjectEventKind } from '../../shared/types.js';

const AGENT: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const MONTHS = ['jan.', 'fev.', 'mar.', 'abr.', 'mai.', 'jun.', 'jul.', 'ago.', 'set.', 'out.', 'nov.', 'dez.'];
const SHORT = 140;

/** Kind chips of the timeline filter: each one stands for a few event kinds. */
export const KIND_GROUPS = {
  turns: { label: 'Turnos', kinds: ['turn.started', 'turn.completed', 'turn.interrupted'] },
  approvals: { label: 'Aprovações', kinds: ['approval.requested', 'approval.resolved'] },
  problems: { label: 'Erros e cota', kinds: ['error', 'quota'] },
  panes: { label: 'Painéis', kinds: ['pane.created', 'pane.closed'] },
  teams: { label: 'Retenção e travas', kinds: ['team.held', 'team.released', 'retry.capped', 'retry.released', 'rule.blocked', 'rule.flagged', 'rule.released', 'alarm', 'secret.blocked', 'secret.released'] },
  guided: { label: 'Time guiado', kinds: ['charter.updated', 'handoff', 'criterion.checked', 'decision', 'task.tokens', 'team.reviewed'] },
  connectors: { label: 'Conectores', kinds: ['connector.started', 'connector.stopped', 'connector.failed', 'connector.call'] },
} as const satisfies Record<string, { label: string; kinds: readonly ProjectEventKind[] }>;
export type KindGroup = keyof typeof KIND_GROUPS;

export interface TimelineFilter {
  paneId?: string;
  teamId?: string;
  /** Empty = every kind. */
  groups: readonly KindGroup[];
}

/** The `kinds` param of `events.list` for the chosen chips (undefined = all). */
export function kindsOf(groups: readonly KindGroup[]): ProjectEventKind[] | undefined {
  if (groups.length === 0) return undefined;
  return groups.flatMap((g) => [...KIND_GROUPS[g].kinds]);
}

/** Whether a live event passes the filter (the same rule `events.list` applies on the daemon). */
export function matchesFilter(e: ProjectEvent, f: TimelineFilter): boolean {
  if (f.paneId !== undefined && e.paneId !== f.paneId) return false;
  if (f.teamId !== undefined && e.teamId !== f.teamId) return false;
  const kinds = kindsOf(f.groups);
  return kinds === undefined || kinds.includes(e.kind);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

function short(s: string): string {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > SHORT ? `${line.slice(0, SHORT)}…` : line;
}

function paneWhat(data: Record<string, unknown>): string {
  const kind = str(data['paneKind']);
  if (kind === 'terminal') return 'terminal';
  if (kind === 'note') return 'nota';
  if (kind === 'label') return 'título';
  const role = str(data['role']);
  const agent = str(data['agent']) as AgentId | undefined;
  const who = agent && agent in AGENT ? ` ${AGENT[agent]}` : '';
  if (role === 'master') return `líder de time${who}`;
  if (role === 'worker') return `worker${who}`;
  if (role === 'coordinator') return 'Coordenador';
  return `agente${who}`;
}

/** Short pt-BR text of an event (the pane's `#n título` is shown apart). Pure. */
export function eventLabel(e: Pick<ProjectEvent, 'kind' | 'data'>): string {
  const d = e.data;
  const text = str(d['text']);
  switch (e.kind) {
    case 'pane.created':
      return `${paneWhat(d)} aberto`;
    case 'pane.closed':
      return `${paneWhat(d)} fechado`;
    case 'turn.started':
      return 'começou a trabalhar';
    case 'turn.completed':
      if (d['reason'] === 'error') return text ? `turno terminou com erro: ${short(text)}` : 'turno terminou com erro';
      return text ? `concluiu: ${short(text)}` : 'concluiu o turno';
    case 'turn.interrupted':
      return 'turno interrompido';
    case 'approval.requested': {
      const title = str(d['title']);
      return title ? `pediu aprovação: ${short(title)}` : 'pediu aprovação';
    }
    case 'approval.resolved':
      return d['decision'] === 'allow' ? 'aprovação permitida' : d['decision'] === 'allow_always' ? 'aprovação permitida (sempre liberar)' : d['decision'] === 'deny' ? 'aprovação negada' : 'aprovação respondida';
    case 'error':
      return text ? `erro: ${short(text)}` : 'erro';
    case 'quota':
      return text ? `limite de uso: ${short(text)}` : 'limite de uso atingido';
    case 'team.held': {
      const label = str(d['label']);
      return label ? `time retido (${label})` : 'time retido';
    }
    case 'team.released':
      return 'time liberado';
    case 'retry.capped': {
      const cap = d['cap'];
      return typeof cap === 'number' ? `chegou ao teto de ${cap} correções` : 'chegou ao teto de correções';
    }
    case 'retry.released':
      return 'correções liberadas';
    case 'rule.blocked': {
      const rule = str(d['rule']);
      const path = str(d['path']);
      return `edição barrada pela regra ${rule ?? '?'}${path ? `: ${short(path)}` : ''}`;
    }
    case 'rule.flagged': {
      const rule = str(d['rule']);
      return `editou caminho protegido (regra ${rule ?? '?'})`;
    }
    case 'rule.released': {
      const rule = str(d['rule']);
      return `regra ${rule ?? '?'} liberada`;
    }
    case 'alarm': {
      const min = d['minutes'];
      const n = typeof min === 'number' ? ` há ${min} min` : '';
      return d['alarm'] === 'approval' ? `espera aprovação${n}` : `sem saída${n}`;
    }
    case 'charter.updated':
      return 'ficha do time atualizada';
    case 'handoff': {
      const status = str(d['status']);
      if (d['missing'] === true) return 'entregou sem handoff';
      return status ? `handoff: ${HANDOFF_STATUS[status] ?? status}` : 'handoff';
    }
    case 'criterion.checked':
      return `${d['checked'] === false ? 'desmarcou' : 'marcou'} critério${text ? `: ${short(text)}` : ''}`;
    case 'decision':
      return text ? `decisão: ${short(text)}` : 'decisão registrada';
    case 'task.tokens': {
      const used = d['used'];
      const budget = d['budget'];
      const n = typeof used === 'number' ? used.toLocaleString('pt-BR') : '?';
      return typeof budget === 'number' ? `tarefa usou ${n} de ${budget.toLocaleString('pt-BR')} tokens` : `tarefa usou ${n} tokens`;
    }
    case 'secret.blocked': {
      const kind = str(d['secret']);
      return `mensagem barrada: parece ${kind ?? 'um segredo'}`;
    }
    case 'secret.released':
      return 'segredo liberado só esta vez';
    case 'team.reviewed':
      return text ? `revisão do time: ${short(text)}` : 'revisão do time feita';
    case 'connector.started': {
      const ms = d['ms'];
      return `conector ${str(d['name']) ?? '?'} ligado${typeof ms === 'number' ? ` em ${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s` : ''}`;
    }
    case 'connector.stopped':
      return `conector ${str(d['name']) ?? '?'} desligado${STOP_REASON[str(d['reason']) ?? ''] ?? ''}`;
    case 'connector.failed': {
      const reason = str(d['reason']);
      return `conector ${str(d['name']) ?? '?'} falhou${reason ? `: ${short(reason)}` : ''}`;
    }
    case 'connector.call': {
      const ms = d['ms'];
      const result = str(d['result']);
      const how = result === 'denied' ? ' (recusada)' : result === 'error' ? ' (erro)' : '';
      return `usou ${str(d['name']) ?? '?'} · ${str(d['tool']) ?? '?'}${how}${typeof ms === 'number' ? ` — ${ms} ms` : ''}`;
    }
  }
}

const HANDOFF_STATUS: Record<string, string> = { done: 'pronto', partial: 'parcial', blocked: 'bloqueado' };
const STOP_REASON: Record<string, string> = {
  idle: ' (ocioso)',
  limit: ' (limite de conectores ligados)',
  edit: ' (configuração mudou)',
  pane: ' (painel fechado)',
  project: ' (projeto fechado)',
  shutdown: ' (Quadro encerrado)',
  manual: ' (à mão)',
  exited: ' (o processo saiu sozinho)',
};

/** Tone of the row (colors the icon). */
export function eventTone(kind: ProjectEventKind): 'ok' | 'warn' | 'bad' | 'muted' {
  switch (kind) {
    case 'turn.completed':
    case 'team.released':
    case 'retry.released':
    case 'rule.released':
    case 'handoff':
    case 'criterion.checked':
    case 'team.reviewed':
      return 'ok';
    case 'secret.blocked':
    case 'connector.failed':
      return 'bad';
    case 'secret.released':
      return 'warn';
    case 'rule.blocked':
    case 'rule.flagged':
    case 'alarm':
      return 'warn';
    case 'approval.requested':
    case 'team.held':
    case 'retry.capped':
    case 'turn.interrupted':
      return 'warn';
    case 'error':
    case 'quota':
      return 'bad';
    default:
      return 'muted';
  }
}

const pad = (n: number): string => String(n).padStart(2, '0');
const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "14:05" in local time. */
export function timeOf(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface DayGroup {
  key: string;
  label: string;
  events: ProjectEvent[];
}

/** Groups events (already newest first) by local day: "Hoje", "Ontem", "24 de nov." (with the year when it differs). Pure. */
export function groupByDay(events: readonly ProjectEvent[], now: number): DayGroup[] {
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const out: DayGroup[] = [];
  for (const e of events) {
    const d = new Date(e.ts);
    const key = dayKey(d);
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      const label =
        key === dayKey(today)
          ? 'Hoje'
          : key === dayKey(yesterday)
            ? 'Ontem'
            : `${d.getDate()} de ${MONTHS[d.getMonth()]}${d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : ''}`;
      g = { key, label, events: [] };
      out.push(g);
    }
    g.events.push(e);
  }
  return out;
}

/** Adds a live event on top, ignoring one already listed (the page and the broadcast can overlap). Pure. */
export function prependEvent(list: readonly ProjectEvent[], e: ProjectEvent): ProjectEvent[] {
  if (list.some((x) => x.id === e.id)) return [...list];
  return [e, ...list];
}

/** Appends an older page, dropping ids already listed. Pure. */
export function appendPage(list: readonly ProjectEvent[], page: readonly ProjectEvent[]): ProjectEvent[] {
  const seen = new Set(list.map((e) => e.id));
  return [...list, ...page.filter((e) => !seen.has(e.id))];
}
