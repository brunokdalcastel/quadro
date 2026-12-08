import type { AgentEvent } from '../types.js';
import type { SlashCommand } from '../../../shared/types.js';
import { claudeUsageWindows, type UsageWindow } from '../../../shared/usage.js';
import { classifyQuotaError } from '../quotaError.js';

export const TOOL_OUTPUT_CAP = 16 * 1024;

export interface ClaudeState {
  textSeq: number;
  /** Ids of text blocks started by stream events and not yet closed by a full `assistant` message. */
  openText: string[];
  sessionId?: string;
  /** Last quota windows from a `rate_limit_event`, and when (ms): classifies the error that ends a turn. */
  windows?: UsageWindow[];
  windowsAt?: number;
  /** Commands the CLI only runs in its interactive terminal (from `init`): left out of the menu. */
  terminalCommands?: string[];
}
export const newClaudeState = (): ClaudeState => ({ textSeq: 0, openText: [] });

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function cap(s: string): string {
  return s.length > TOOL_OUTPUT_CAP ? `${s.slice(0, TOOL_OUTPUT_CAP)}...` : s;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (isObj(c) && c['type'] === 'text' ? (str(c['text']) ?? '') : ''))
      .filter((t) => t.length > 0)
      .join('\n');
  }
  return '';
}

/** Names starting with `__` are internal to the CLI. */
function offerable(name: string, terminal: readonly string[]): boolean {
  return name.length > 0 && !name.startsWith('__') && !terminal.includes(name);
}

/** `init.slash_commands` (names only). */
export function initCommands(obj: Obj, terminal: readonly string[]): SlashCommand[] {
  const names = obj['slash_commands'];
  if (!Array.isArray(names)) return [];
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const n of names) {
    if (typeof n !== 'string' || !offerable(n, terminal) || seen.has(n)) continue;
    seen.add(n);
    out.push({ name: n });
  }
  return out;
}

/** `commands_changed.commands` (with descriptions). */
export function changedCommands(obj: Obj, terminal: readonly string[]): SlashCommand[] | undefined {
  const list = obj['commands'];
  if (!Array.isArray(list)) return undefined;
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const c of list) {
    if (!isObj(c)) continue;
    const name = str(c['name']);
    if (!name || !offerable(name, terminal) || seen.has(name)) continue;
    seen.add(name);
    const description = str(c['description'])?.trim();
    const argumentHint = str(c['argumentHint'])?.trim();
    out.push({ name, ...(description && { description }), ...(argumentHint && { argumentHint }) });
  }
  return out;
}

/** Pure mapping of one stream-json line from `claude -p` to agent events. */
export function mapClaudeLine(obj: unknown, state: ClaudeState, now: number = Date.now()): AgentEvent[] {
  if (!isObj(obj)) return [];
  const type = obj['type'];
  const out: AgentEvent[] = [];

  if (type === 'system' && obj['subtype'] === 'init') {
    const sessionId = str(obj['session_id']);
    if (sessionId) {
      state.sessionId = sessionId;
      const model = str(obj['model']);
      out.push({ type: 'session', sessionId, ...(model !== undefined && { model }) });
    }
    const terminal = obj['terminal_slash_commands'];
    state.terminalCommands = Array.isArray(terminal) ? terminal.filter((t): t is string => typeof t === 'string') : [];
    const commands = initCommands(obj, state.terminalCommands);
    if (commands.length > 0) out.push({ type: 'commands', commands });
    const servers = obj['mcp_servers'];
    if (Array.isArray(servers)) {
      for (const s of servers) {
        if (isObj(s) && s['name'] === 'quadro' && s['status'] !== 'connected') {
          out.push({
            type: 'error',
            message: `MCP server "quadro" is ${String(s['status'])}; approvals and orchestration are unavailable`,
          });
        }
      }
    }
    return out;
  }

  if (type === 'system' && obj['subtype'] === 'commands_changed') {
    const commands = changedCommands(obj, state.terminalCommands ?? []);
    if (commands) out.push({ type: 'commands', commands });
    return out;
  }

  if (type === 'stream_event') {
    const ev = obj['event'];
    if (!isObj(ev)) return out;
    if (ev['type'] === 'content_block_start') {
      const block = ev['content_block'];
      if (isObj(block) && block['type'] === 'text') {
        state.textSeq++;
        state.openText.push(`t${state.textSeq}`);
      }
    } else if (ev['type'] === 'content_block_delta') {
      const d = ev['delta'];
      if (isObj(d) && d['type'] === 'text_delta') {
        const text = str(d['text']);
        const id = state.openText[state.openText.length - 1];
        if (text && id) out.push({ type: 'text.delta', itemId: id, delta: text });
      }
    }
    return out;
  }

  if (type === 'assistant') {
    const message = obj['message'];
    const content = isObj(message) ? message['content'] : undefined;
    if (!Array.isArray(content)) return out;
    for (const block of content) {
      if (!isObj(block)) continue;
      if (block['type'] === 'text') {
        const text = str(block['text']) ?? '';
        let id = state.openText.shift();
        if (!id) {
          state.textSeq++;
          id = `t${state.textSeq}`;
        }
        out.push({ type: 'text.done', itemId: id, text });
      } else if (block['type'] === 'tool_use') {
        const id = str(block['id']);
        if (id) out.push({ type: 'tool.start', itemId: id, name: str(block['name']) ?? 'tool', input: block['input'] });
      }
    }
    return out;
  }

  if (type === 'user') {
    const message = obj['message'];
    const content = isObj(message) ? message['content'] : undefined;
    if (!Array.isArray(content)) return out;
    for (const block of content) {
      if (isObj(block) && block['type'] === 'tool_result') {
        const id = str(block['tool_use_id']);
        if (!id) continue;
        const output = cap(toolResultText(block['content']));
        out.push({ type: 'tool.end', itemId: id, ok: block['is_error'] !== true, ...(output.length > 0 && { output }) });
      }
    }
    return out;
  }

  if (type === 'rate_limit_event') {
    const windows = claudeUsageWindows(obj['rate_limit_info']);
    if (windows.length > 0) {
      state.windows = windows;
      state.windowsAt = now;
      out.push({ type: 'usage', kind: 'quota', windows });
    }
    return out;
  }

  if (type === 'result') {
    const lastText = str(obj['result']) ?? '';
    const terminal = str(obj['terminal_reason']) ?? '';
    const isError = obj['is_error'] === true;
    state.openText = [];
    let reason: 'completed' | 'interrupted' | 'error' = 'completed';
    if (terminal.startsWith('aborted')) reason = 'interrupted';
    else if (isError || (str(obj['subtype']) ?? 'success') !== 'success') reason = 'error';
    if (reason === 'error') {
      const message = lastText || `turn failed (${str(obj['subtype']) ?? 'error'})`;
      const q = classifyQuotaError({ agent: 'claude', message, ...(state.windows && { recentWindows: state.windows }), ...(state.windowsAt !== undefined && { windowsAt: state.windowsAt }), now });
      out.push({ type: 'error', message, ...(q.quota && { reason: 'quota' as const, ...(q.resetsAt !== undefined && { resetsAt: q.resetsAt }) }) });
    }
    out.push({ type: 'turn.end', reason, lastText, ...(obj['usage'] !== undefined && { usage: obj['usage'] }) });
    out.push({ type: 'status', status: 'idle' });
    return out;
  }

  return out;
}
