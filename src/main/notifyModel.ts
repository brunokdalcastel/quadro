// Pure logic for desktop notifications (no electron imports, so it is unit-testable).

export interface PaneInfo {
  id: string;
  projectId: string;
  number: number;
  agent?: string;
}

export interface Toast {
  title: string;
  body: string;
  paneId?: string;
  projectId?: string;
}

const AGENT_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', agy: 'Antigravity' };
const BODY_CAP = 140;

export function agentLabel(agent: string | undefined): string {
  return (agent && AGENT_LABEL[agent]) || 'Agente';
}

function cap(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > BODY_CAP ? `${t.slice(0, BODY_CAP - 1)}…` : t;
}

/** Last known panes, kept from `pane.*` events and an initial listing. */
export class PaneDirectory {
  private readonly panes = new Map<string, PaneInfo>();

  get(id: string): PaneInfo | undefined {
    return this.panes.get(id);
  }

  replaceAll(list: unknown[]): void {
    this.panes.clear();
    for (const p of list) this.upsert(p);
  }

  private upsert(raw: unknown): void {
    const p = raw as { id?: unknown; projectId?: unknown; number?: unknown; kind?: unknown; config?: { agent?: unknown } } | null;
    if (!p || typeof p.id !== 'string' || typeof p.projectId !== 'string' || typeof p.number !== 'number') return;
    const agent = p.kind === 'agent' && typeof p.config?.agent === 'string' ? p.config.agent : undefined;
    this.panes.set(p.id, { id: p.id, projectId: p.projectId, number: p.number, ...(agent !== undefined && { agent }) });
  }

  apply(topic: string, data: unknown): void {
    if (topic === 'pane.created' || topic === 'pane.updated') this.upsert(data);
    else if (topic === 'pane.deleted') {
      const id = (data as { id?: unknown } | null)?.id;
      if (typeof id === 'string') this.panes.delete(id);
    }
  }
}

export interface Frame {
  topic: string;
  data: unknown;
}

const WATCHED = ['"topic":"notify"', '"topic":"pane.created"', '"topic":"pane.updated"', '"topic":"pane.deleted"'];

/** Cheaply decides whether a daemon text frame matters here and parses only those. */
export function parseFrame(text: string): Frame | undefined {
  if (!text.startsWith('{"t":"evt"')) return undefined;
  const agent = text.includes('"topic":"agent.event"') && (text.includes('"type":"turn.end"') || text.includes('"type":"approval.request"'));
  if (!agent && !WATCHED.some((w) => text.includes(w))) return undefined;
  try {
    const f = JSON.parse(text) as { topic?: unknown; data?: unknown };
    return typeof f.topic === 'string' ? { topic: f.topic, data: f.data } : undefined;
  } catch {
    return undefined;
  }
}

/** Turns a daemon event into a notification, or undefined when nothing should be shown. */
export function describeEvent(topic: string, data: unknown, dir: PaneDirectory): Toast | undefined {
  if (topic === 'notify') {
    const n = data as { projectId?: unknown; paneId?: unknown; message?: unknown } | null;
    if (!n || typeof n.message !== 'string') return undefined;
    const pane = typeof n.paneId === 'string' ? dir.get(n.paneId) : undefined;
    return {
      title: pane ? `#${pane.number} ${agentLabel(pane.agent)}` : 'Quadro',
      body: cap(n.message),
      ...(pane && { paneId: pane.id, projectId: pane.projectId }),
      ...(!pane && typeof n.projectId === 'string' && { projectId: n.projectId }),
    };
  }
  if (topic !== 'agent.event') return undefined;
  const e = data as { paneId?: unknown; event?: { type?: unknown; reason?: unknown; lastText?: unknown; title?: unknown } } | null;
  if (!e || typeof e.paneId !== 'string' || !e.event) return undefined;
  const pane = dir.get(e.paneId);
  if (!pane) return undefined;
  const ref = { paneId: pane.id, projectId: pane.projectId };
  if (e.event.type === 'turn.end') {
    if (e.event.reason === 'interrupted') return undefined;
    const failed = e.event.reason === 'error';
    return {
      title: `#${pane.number} ${agentLabel(pane.agent)} ${failed ? 'terminou com erro' : 'terminou'}`,
      body: typeof e.event.lastText === 'string' ? cap(e.event.lastText) : '',
      ...ref,
    };
  }
  if (e.event.type === 'approval.request') {
    return { title: `#${pane.number} pede aprovação`, body: typeof e.event.title === 'string' ? cap(e.event.title) : '', ...ref };
  }
  return undefined;
}
