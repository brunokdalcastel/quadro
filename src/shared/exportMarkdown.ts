import { leadSummary } from './leadStatusText.js';
import { toolLabel } from './toolLabels.js';
import { LeadEventSchema, MessageFromSchema, ReceiptCommandSchema, type AgentId, type LeadEvent } from './types.js';

/** Upper bound of one exported file; past it the export is cut (C3). */
export const EXPORT_MAX_BYTES = 16 * 1024 * 1024;
export const EXPORT_TRUNCATED_NOTE = '(exportação truncada)';

const CLI_NAME: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** One persisted transcript row (`agent.transcript` / `TranscriptRepo`). */
export interface ExportItem {
  seq: number;
  kind: string;
  text: string;
  meta?: unknown;
  ts: number;
}

export interface ExportMeta {
  /** Pane title; the coordinator uses "Coordenador". */
  pane: string;
  number: number;
  agent: AgentId;
  model?: string | undefined;
  project: string;
  exportedAt: number;
}

/** YAML double-quoted scalar: backslash, quote and control characters escaped. */
export function yamlString(v: string): string {
  const body = v.replace(/[\\"\u0000-\u001f\u007f]/g, (c) => {
    switch (c) {
      case '\\':
        return '\\\\';
      case '"':
        return '\\"';
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\t':
        return '\\t';
      default:
        return `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`;
    }
  });
  return `"${body}"`;
}

const encoder = new TextEncoder();
const bytes = (s: string): number => encoder.encode(s).length;
const iso = (ms: number): string => new Date(ms).toISOString();

const metaOf = (it: ExportItem): Record<string, unknown> => (it.meta && typeof it.meta === 'object' ? (it.meta as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

type Speaker = 'user' | 'coordinator' | 'lead' | 'agent';

function speakerHeading(s: Speaker, agent: AgentId): string {
  switch (s) {
    case 'user':
      return '## Usuário';
    case 'coordinator':
      return '## Mensagem do Coordenador';
    case 'lead':
      return '## Mensagem do líder de time';
    case 'agent':
      return `## ${CLI_NAME[agent]}`;
  }
}

/** Markdown of one agent pane's transcript, with a YAML frontmatter Obsidian reads. Pure. */
export function transcriptToMarkdown(meta: ExportMeta, items: ExportItem[], maxBytes: number = EXPORT_MAX_BYTES): string {
  const first = items[0];
  const last = items.at(-1);
  const front = [
    '---',
    `pane: ${yamlString(meta.pane)}`,
    `pane_number: ${meta.number}`,
    `agent: ${yamlString(CLI_NAME[meta.agent])}`,
    ...(meta.model !== undefined ? [`model: ${yamlString(meta.model)}`] : []),
    `project: ${yamlString(meta.project)}`,
    `exported_at: ${yamlString(iso(meta.exportedAt))}`,
    ...(first ? [`first_item: ${yamlString(iso(first.ts))}`] : []),
    ...(last ? [`last_item: ${yamlString(iso(last.ts))}`] : []),
    '---',
    '',
    `# ${meta.pane}`,
    '',
  ].join('\n');

  // Tool results, by the item id of their start.
  const ends = new Map<string, boolean>();
  for (const it of items) if (it.kind === 'tool.end') ends.set(str(metaOf(it)['itemId']), metaOf(it)['ok'] !== false);
  const approvals = new Map<string, string>();
  for (const it of items) if (it.kind === 'approval.resolved') approvals.set(str(metaOf(it)['approvalId']), it.text);

  const blocks: string[] = [];
  let speaker: Speaker | undefined;
  const say = (s: Speaker, body: string): void => {
    if (s !== speaker) blocks.push(speakerHeading(s, meta.agent));
    speaker = s;
    blocks.push(body);
  };
  /** A line that belongs to the agent's turn (tools, approvals, errors) without repeating the heading. */
  const note = (line: string): void => {
    if (speaker !== 'agent') blocks.push(speakerHeading('agent', meta.agent));
    speaker = 'agent';
    blocks.push(`> ${line}`);
  };

  for (const it of items) {
    const m = metaOf(it);
    switch (it.kind) {
      case 'user': {
        const from = MessageFromSchema.safeParse(m['from']);
        const thumbs = Array.isArray(m['thumbs']) ? m['thumbs'].length : 0;
        const images = Array.from({ length: thumbs }, () => '[imagem]').join(' ');
        const body = [it.text.trim(), images].filter((x) => x !== '').join('\n\n');
        say(from.success ? from.data.role : 'user', body === '' ? '(mensagem vazia)' : body);
        break;
      }
      case 'text':
        if (it.text.trim() !== '') say('agent', it.text.trim());
        break;
      case 'tool.start': {
        const id = str(m['itemId']);
        const ok = ends.get(id);
        const state = ok === undefined ? 'sem resposta' : ok ? 'ok' : 'falhou';
        note(`ferramenta: ${toolLabel(it.text, m['input'])} — ${state}`);
        break;
      }
      case 'approval.request': {
        const decision = approvals.get(str(m['approvalId']));
        const state = decision === undefined ? 'sem resposta' : decision === 'allow' ? 'permitida' : decision === 'allow_always' ? 'permitida (sempre liberar)' : 'negada';
        note(`aprovação: ${it.text} — ${state}`);
        break;
      }
      case 'error':
        note(`erro: ${it.text.trim().split('\n')[0] ?? ''}`);
        break;
      case 'guard':
        if (m['released'] !== true) note(`bloqueado pela regra ${it.text}: ${str(m['path'])}`);
        break;
      case 'guardFlag':
        note(`editou caminho protegido (regra ${it.text})`);
        break;
      case 'receipt': {
        const commands = Array.isArray(m['commands']) ? m['commands'].flatMap((x) => { const p = ReceiptCommandSchema.safeParse(x); return p.success ? [p.data] : []; }) : [];
        const lines = commands.map((c) => {
          const state = c.exitCode !== undefined ? `saída ${c.exitCode}` : c.ok ? 'ok' : 'falhou';
          const cmd = (c.command.split('\n')[0] ?? '').replaceAll('`', "'");
          return `- \`${cmd}\` — ${state} · painel ${c.paneNumber} · ${Math.max(1, Math.round(c.durationMs / 1000))} s`;
        });
        const more = typeof m['more'] === 'number' && m['more'] > 0 ? [`- … e mais ${m['more']}`] : [];
        const suspicious = Array.isArray(m['suspicious']) && m['suspicious'].length > 0 ? ['', '> verde suspeito: um worker editou caminho protegido neste turno'] : [];
        blocks.push([`**${it.text.trim().split(' · ')[0] ?? 'Recibo'}**`, '', ...lines, ...more, ...suspicious].join('\n'));
        speaker = undefined;
        break;
      }
      case 'leadStatus': {
        const events: LeadEvent[] = Array.isArray(m['events'])
          ? m['events'].flatMap((x) => {
              const p = LeadEventSchema.safeParse(x);
              return p.success ? [p.data] : [];
            })
          : [];
        const more = typeof m['more'] === 'number' ? m['more'] : 0;
        const line = events.length > 0 ? leadSummary(events, more) : it.text.trim().split('\n')[0] ?? '';
        blocks.push(`> status dos líderes: ${line}`);
        speaker = undefined;
        break;
      }
      default:
        break; // tool.end, approval.resolved, turn.end: folded into the lines above
    }
  }

  let out = front;
  let size = bytes(out);
  const tail = `\n${EXPORT_TRUNCATED_NOTE}\n`;
  const room = maxBytes - bytes(tail);
  for (const b of blocks) {
    const piece = `\n${b}\n`;
    const n = bytes(piece);
    if (size + n > room) return out + tail;
    out += piece;
    size += n;
  }
  return out;
}

/** Characters Windows refuses in a file name, plus control characters. */
const BAD_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

/** `<projeto>-painel-<n>-<aaaa-mm-dd>.md`, with the project name made safe for a file name. */
export function defaultExportName(project: string, n: number, date: Date): string {
  const safe =
    project
      .replace(BAD_FILE_CHARS, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 80) || 'quadro';
  const pad = (x: number): string => String(x).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${safe}-painel-${n}-${day}.md`;
}
