import type { ThreadItem } from './protocol/v2/ThreadItem.js';
import { codexUsageWindows, type UsageWindow } from '../../../shared/usage.js';
import { classifyQuotaError, isCodexQuotaInfo } from '../quotaError.js';
import type { AgentEvent } from '../types.js';

/** Per-thread mapper state; one instance per harness. */
export interface CodexState {
  /** Text of the last completed assistant message of the current turn. */
  lastText: string;
  /** Latest `thread/tokenUsage/updated` payload. */
  usage: unknown;
  /** Id of the turn in progress (needed by `turn/interrupt`); undefined when idle. */
  turnId: string | undefined;
  /** Last quota windows (`account/rateLimits/updated`) and when (ms), for the turn-ending error. */
  windows?: UsageWindow[];
  windowsAt?: number;
}

export function newCodexState(): CodexState {
  return { lastText: '', usage: undefined, turnId: undefined };
}

const OUTPUT_CAP = 4096;

function cap(s: string, n = OUTPUT_CAP): string {
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function mcpOutput(item: Extract<ThreadItem, { type: 'mcpToolCall' }>): string | undefined {
  if (item.error) return item.error.message;
  const parts: string[] = [];
  for (const c of item.result?.content ?? []) {
    if (isObj(c) && typeof c['text'] === 'string') parts.push(c['text']);
  }
  return parts.length > 0 ? cap(parts.join('\n')) : undefined;
}

function toolStart(item: ThreadItem): AgentEvent | undefined {
  switch (item.type) {
    case 'commandExecution':
      return { type: 'tool.start', itemId: item.id, name: 'shell', input: { command: item.command, cwd: item.cwd } };
    case 'fileChange':
      return {
        type: 'tool.start',
        itemId: item.id,
        name: 'apply_patch',
        input: { files: item.changes.map((c) => ({ path: c.path, kind: c.kind.type })) },
      };
    case 'mcpToolCall':
      return { type: 'tool.start', itemId: item.id, name: `${item.server}.${item.tool}`, input: item.arguments };
    case 'dynamicToolCall':
      return { type: 'tool.start', itemId: item.id, name: item.tool, input: item.arguments };
    case 'webSearch':
      return { type: 'tool.start', itemId: item.id, name: 'web_search', input: { query: item.query } };
    default:
      return undefined;
  }
}

function toolEnd(item: ThreadItem): AgentEvent | undefined {
  switch (item.type) {
    case 'commandExecution': {
      const ok = item.status === 'completed' && (item.exitCode ?? 0) === 0;
      const out = item.aggregatedOutput ? cap(item.aggregatedOutput) : item.status === 'declined' ? 'declined' : undefined;
      return { type: 'tool.end', itemId: item.id, ok, ...(out !== undefined && { output: out }), ...(typeof item.exitCode === 'number' && { exitCode: item.exitCode }) };
    }
    case 'fileChange': {
      const ok = item.status === 'completed';
      return { type: 'tool.end', itemId: item.id, ok, ...(item.status === 'declined' && { output: 'declined' }) };
    }
    case 'mcpToolCall': {
      const out = mcpOutput(item);
      return { type: 'tool.end', itemId: item.id, ok: item.status === 'completed' && !item.error, ...(out !== undefined && { output: out }) };
    }
    case 'dynamicToolCall': {
      const text = (item.contentItems ?? []).flatMap((c) => (c.type === 'inputText' ? [c.text] : [])).join('\n');
      return { type: 'tool.end', itemId: item.id, ok: item.success ?? item.status === 'completed', ...(text && { output: cap(text) }) };
    }
    case 'webSearch':
      return { type: 'tool.end', itemId: item.id, ok: true };
    default:
      return undefined;
  }
}

/**
 * Pure mapping of one app-server notification to agent events. Unknown methods and malformed
 * payloads map to nothing.
 */
export function mapCodexNotification(method: string, params: unknown, state: CodexState, now: number = Date.now()): AgentEvent[] {
  if (!isObj(params)) return [];
  switch (method) {
    case 'account/rateLimits/updated': {
      const { windows, plan } = codexUsageWindows(params['rateLimits']);
      if (windows.length > 0) {
        state.windows = windows;
        state.windowsAt = now;
      }
      return windows.length > 0 ? [{ type: 'usage', kind: 'quota', windows, ...(plan !== undefined && { plan }) }] : [];
    }
    case 'turn/started': {
      const turn = params['turn'];
      state.turnId = isObj(turn) ? str(turn['id']) : undefined;
      state.lastText = '';
      return [{ type: 'status', status: 'working' }];
    }
    case 'item/agentMessage/delta': {
      const itemId = str(params['itemId']);
      const delta = str(params['delta']);
      return itemId !== undefined && delta !== undefined && delta.length > 0 ? [{ type: 'text.delta', itemId, delta }] : [];
    }
    case 'item/started': {
      const item = params['item'] as ThreadItem | undefined;
      if (!isObj(item)) return [];
      const ev = toolStart(item);
      return ev ? [ev] : [];
    }
    case 'item/completed': {
      const item = params['item'] as ThreadItem | undefined;
      if (!isObj(item)) return [];
      if (item.type === 'agentMessage') {
        if (item.text.length === 0) return [];
        state.lastText = item.text;
        return [{ type: 'text.done', itemId: item.id, text: item.text }];
      }
      const ev = toolEnd(item);
      return ev ? [ev] : [];
    }
    case 'thread/tokenUsage/updated': {
      const usage = params['tokenUsage'];
      state.usage = usage;
      // `last.inputTokens` already includes the cached part (checked on Codex 0.170: 22 042 input, 20 608 cached).
      const last = isObj(usage) ? usage['last'] : undefined;
      const used = isObj(last) ? last['inputTokens'] : undefined;
      if (typeof used !== 'number' || !Number.isFinite(used) || used <= 0) return [];
      const size = isObj(usage) ? usage['modelContextWindow'] : undefined;
      return [{ type: 'context', used: Math.round(used), ...(typeof size === 'number' && Number.isFinite(size) && size > 0 && { size: Math.round(size) }) }];
    }
    case 'turn/completed': {
      const turn = params['turn'];
      if (!isObj(turn)) return [];
      const status = str(turn['status']);
      const reason = status === 'interrupted' ? 'interrupted' : status === 'failed' ? 'error' : 'completed';
      const out: AgentEvent[] = [];
      const err = turn['error'];
      if (reason === 'error') {
        const message = (isObj(err) ? str(err['message']) : undefined) ?? 'turn failed';
        const q = classifyQuotaError({
          agent: 'codex',
          message,
          structured: isObj(err) && isCodexQuotaInfo(err['codexErrorInfo']),
          ...(state.windows && { recentWindows: state.windows }),
          ...(state.windowsAt !== undefined && { windowsAt: state.windowsAt }),
          now,
        });
        out.push({ type: 'error', message, ...(q.quota && { reason: 'quota' as const, ...(q.resetsAt !== undefined && { resetsAt: q.resetsAt }) }) });
      }
      out.push({
        type: 'turn.end',
        reason,
        lastText: state.lastText,
        ...(state.usage !== undefined && { usage: state.usage }),
      });
      out.push({ type: 'status', status: 'idle' });
      state.turnId = undefined;
      return out;
    }
    case 'error': {
      if (params['willRetry'] === true) return [];
      const err = params['error'];
      const msg = isObj(err) ? str(err['message']) : undefined;
      return [{ type: 'error', message: msg ?? 'codex error' }];
    }
    default:
      return [];
  }
}
