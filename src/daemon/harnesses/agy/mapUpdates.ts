import type { PlanEntry, SessionUpdate, StopReason, ToolCallContent } from '@agentclientprotocol/sdk';
import { contextWindow } from '../../../shared/usage.js';
import type { AgentEvent } from '../types.js';

/** Per-session mapper state; one instance per harness. */
export interface AgyState {
  /** Text of the last completed assistant message of the current turn. */
  lastText: string;
  /** Latest `usage_update` payload (context used/size). */
  usage: unknown;
  /** Assistant text accumulated since the last flush (ACP has no "message done" marker). */
  buf: string;
  /** Item id of the open assistant message; undefined when none is open. */
  msgId: string | undefined;
  /** `messageId` of the open message, when the agent provides one. */
  agentMsgId: string | null | undefined;
  /** Monotonic counter for synthesized item ids. */
  seq: number;
  /** Tool calls that got a `tool.start`, mapped to whether they already ended. */
  tools: Map<string, boolean>;
}

export function newAgyState(): AgyState {
  return { lastText: '', usage: undefined, buf: '', msgId: undefined, agentMsgId: undefined, seq: 0, tools: new Map() };
}

const OUTPUT_CAP = 4096;

function cap(s: string, n = OUTPUT_CAP): string {
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

/** Closes the open assistant message (if any) as a `text.done`. */
export function flushText(state: AgyState): AgentEvent[] {
  const id = state.msgId;
  const text = state.buf;
  state.msgId = undefined;
  state.agentMsgId = undefined;
  state.buf = '';
  if (id === undefined || text.trim().length === 0) return [];
  state.lastText = text;
  return [{ type: 'text.done', itemId: id, text }];
}

/** Concatenates the text blocks of a tool result. */
export function toolContentText(content: ToolCallContent[] | null | undefined): string {
  const parts: string[] = [];
  for (const c of content ?? []) {
    if (c.type === 'content' && c.content.type === 'text') parts.push(c.content.text);
    else if (c.type === 'diff') parts.push(`diff: ${c.path}`);
  }
  return parts.join('\n');
}

function planText(entries: PlanEntry[]): string {
  const mark = (s: PlanEntry['status']): string => (s === 'completed' ? '[x]' : s === 'in_progress' ? '[~]' : '[ ]');
  return ['Plan:', ...entries.map((e) => `- ${mark(e.status)} ${e.content}`)].join('\n');
}

function startEvent(id: string, name: string, input: unknown): AgentEvent {
  return { type: 'tool.start', itemId: id, name, input };
}

function toolEvents(
  state: AgyState,
  u: { toolCallId: string; name?: string | null; title?: string | null; kind?: string | null; status?: string | null; rawInput?: unknown; content?: ToolCallContent[] | null; rawOutput?: unknown },
): AgentEvent[] {
  const out: AgentEvent[] = [];
  const id = u.toolCallId;
  if (!state.tools.has(id)) {
    out.push(...flushText(state));
    state.tools.set(id, false);
    out.push(startEvent(id, u.name ?? u.kind ?? 'tool', u.rawInput ?? (u.title ? { title: u.title } : {})));
  }
  if ((u.status === 'completed' || u.status === 'failed') && state.tools.get(id) === false) {
    state.tools.set(id, true);
    const text = toolContentText(u.content);
    out.push({ type: 'tool.end', itemId: id, ok: u.status === 'completed', ...(text.length > 0 && { output: cap(text) }) });
  }
  return out;
}

/**
 * Pure mapping of one ACP `session/update` to agent events. Thoughts, commands, modes and other
 * update kinds map to nothing.
 */
export function mapAgyUpdate(update: SessionUpdate, state: AgyState): AgentEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const c = update.content;
      if (c.type !== 'text' || c.text.length === 0) return [];
      const out: AgentEvent[] = [];
      if (state.msgId !== undefined && update.messageId != null && state.agentMsgId != null && update.messageId !== state.agentMsgId) {
        out.push(...flushText(state));
      }
      if (state.msgId === undefined) {
        state.msgId = `msg_${(state.seq += 1)}`;
        state.agentMsgId = update.messageId;
      }
      state.buf += c.text;
      out.push({ type: 'text.delta', itemId: state.msgId, delta: c.text });
      return out;
    }
    case 'tool_call':
    case 'tool_call_update':
      return toolEvents(state, update);
    case 'plan': {
      const out = flushText(state);
      if (update.entries.length > 0) {
        state.seq += 1;
        out.push({ type: 'text.done', itemId: `plan_${state.seq}`, text: planText(update.entries) });
      }
      return out;
    }
    case 'usage_update':
      state.usage = { used: update.used, size: update.size };
      {
        const out: AgentEvent[] = [];
        const w = contextWindow(update.used, update.size);
        if (w) out.push({ type: 'usage', kind: 'context', windows: [w] });
        if (Number.isFinite(update.used) && update.used >= 0) {
          const size = Number.isFinite(update.size) && update.size > 0 ? Math.round(update.size) : undefined;
          out.push({ type: 'context', used: Math.round(update.used), ...(size !== undefined && { size }) });
        }
        return out;
      }
    default:
      return [];
  }
}

/** Events that close a turn once `session/prompt` resolved with `stopReason`. */
export function finishAgyTurn(state: AgyState, stopReason: StopReason, usage?: unknown): AgentEvent[] {
  const out = flushText(state);
  const cancelled = stopReason === 'cancelled';
  // Tools still open at the end of the turn will never report back.
  for (const [id, ended] of state.tools) {
    if (!ended) out.push({ type: 'tool.end', itemId: id, ok: false, output: cancelled ? 'cancelled' : 'turn ended' });
  }
  state.tools.clear();
  if (stopReason === 'refusal') out.push({ type: 'error', message: 'the agent refused to continue' });
  else if (stopReason === 'max_tokens') out.push({ type: 'error', message: 'the agent hit the output token limit' });
  else if (stopReason === 'max_turn_requests') out.push({ type: 'error', message: 'the agent hit the turn request limit' });
  const reason = cancelled ? 'interrupted' : stopReason === 'end_turn' ? 'completed' : 'error';
  const u = usage ?? state.usage;
  out.push({ type: 'turn.end', reason, lastText: state.lastText, ...(u !== undefined && { usage: u }) });
  out.push({ type: 'status', status: 'idle' });
  state.lastText = '';
  return out;
}

/** Parses `agy models` output: `<id>\t<name>` lines after a "Fetching..." banner. */
export function parseAgyModels(stdout: string): string[] {
  const ids: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const id = line.split('\t')[0]?.trim();
    if (id && /^[a-z0-9][a-z0-9._-]*$/i.test(id) && line.includes('\t')) ids.push(id);
  }
  return ids;
}
