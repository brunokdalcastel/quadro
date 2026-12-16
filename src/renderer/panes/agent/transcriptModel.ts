import { TRANSCRIPT_MAX_ITEMS } from '../../../shared/limits.js';
import { LeadEventSchema, MessageFromSchema, ReceiptCommandSchema, ReceiptCriterionSchema, ReceiptSuspiciousSchema, type AgentEvent, type ApprovalAction, type Decision, type LeadEvent, type MessageFrom, type ReceiptCommand, type ReceiptCriterion, type ReceiptSuspicious } from '../../../shared/types.js';

interface Base {
  /** Stable React key. */
  key: number;
  ts: number;
  /** Present for items loaded from the persisted transcript. */
  seq?: number;
}

export type Item =
  | (Base & { kind: 'user'; text: string; thumbs?: string[]; from?: MessageFrom })
  | (Base & { kind: 'assistant'; itemId: string; text: string; streaming: boolean })
  | (Base & { kind: 'tool'; itemId: string; name: string; input: unknown; done: boolean; ok: boolean; output: string })
  | (Base & { kind: 'approval'; approvalId: string; title: string; detail: string; actions?: ApprovalAction[]; decision?: Decision })
  | (Base & { kind: 'error'; text: string })
  | (Base & { kind: 'guard'; rule: string; path: string; released: boolean })
  | (Base & { kind: 'guardFlag'; rule: string; paths: string[] })
  | (Base & { kind: 'receipt'; commands: ReceiptCommand[]; failed: number; more: number; suspicious: ReceiptSuspicious[]; criteria: ReceiptCriterion[] })
  | (Base & { kind: 'leadStatus'; text: string; events: LeadEvent[]; more: number })
  | (Base & { kind: 'turnEnd'; reason: 'completed' | 'interrupted' | 'error'; durationMs?: number });

/** Row shape returned by `agent.transcript`. */
export interface StoredItem {
  seq: number;
  kind: string;
  text: string;
  meta?: unknown;
  ts: number;
}

let nextKey = 1;
const k = (): number => nextKey++;

function cap(items: Item[]): Item[] {
  return items.length > TRANSCRIPT_MAX_ITEMS ? items.slice(items.length - TRANSCRIPT_MAX_ITEMS) : items;
}

function findLast<T extends Item>(items: Item[], pred: (i: Item) => i is T): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it && pred(it)) return i;
  }
  return -1;
}

function replaceAt(items: Item[], index: number, item: Item): Item[] {
  const out = items.slice();
  out[index] = item;
  return out;
}

/** Closes every assistant message that is still streaming (e.g. when the turn ends). */
function closeStreaming(items: Item[]): Item[] {
  return items.some((i) => i.kind === 'assistant' && i.streaming)
    ? items.map((i) => (i.kind === 'assistant' && i.streaming ? { ...i, streaming: false } : i))
    : items;
}

function lastUserTs(items: Item[]): number | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind === 'user' || it?.kind === 'leadStatus') return it.ts;
  }
  return undefined;
}

type Assistant = Extract<Item, { kind: 'assistant' }>;
type Tool = Extract<Item, { kind: 'tool' }>;
type Approval = Extract<Item, { kind: 'approval' }>;

/** Pure reducer: folds one daemon event into the visible list. Never mutates `items`. */
export function reduce(items: Item[], e: AgentEvent, ts: number = Date.now(), seq?: number): Item[] {
  const base = { key: k(), ts, ...(seq !== undefined && { seq }) };
  switch (e.type) {
    case 'user':
      return cap([...items, { ...base, kind: 'user', text: e.text, ...(e.thumbs && { thumbs: e.thumbs }), ...(e.from && { from: e.from }) }]);

    case 'text.delta': {
      const i = findLast(items, (x): x is Assistant => x.kind === 'assistant' && x.itemId === e.itemId);
      const cur = i >= 0 ? items[i] : undefined;
      if (cur?.kind === 'assistant') return replaceAt(items, i, { ...cur, text: cur.text + e.delta, streaming: true });
      return cap([...items, { ...base, kind: 'assistant', itemId: e.itemId, text: e.delta, streaming: true }]);
    }

    case 'text.done': {
      const i = findLast(items, (x): x is Assistant => x.kind === 'assistant' && x.itemId === e.itemId);
      const cur = i >= 0 ? items[i] : undefined;
      if (cur?.kind === 'assistant') return replaceAt(items, i, { ...cur, text: e.text, streaming: false, ...(seq !== undefined && { seq }) });
      return cap([...items, { ...base, kind: 'assistant', itemId: e.itemId, text: e.text, streaming: false }]);
    }

    case 'tool.start':
      return cap([...items, { ...base, kind: 'tool', itemId: e.itemId, name: e.name, input: e.input, done: false, ok: true, output: '' }]);

    case 'tool.end': {
      const i = findLast(items, (x): x is Tool => x.kind === 'tool' && x.itemId === e.itemId);
      const cur = i >= 0 ? items[i] : undefined;
      if (cur?.kind !== 'tool') return items; // its start is on an older, not yet loaded page
      return replaceAt(items, i, { ...cur, done: true, ok: e.ok, output: e.output ?? '' });
    }

    case 'approval.request':
      if (items.some((x) => x.kind === 'approval' && x.approvalId === e.approvalId)) return items;
      return cap([...items, { ...base, kind: 'approval', approvalId: e.approvalId, title: e.title, detail: e.detail, ...(e.actions && { actions: e.actions }) }]);

    case 'approval.resolved': {
      const i = findLast(items, (x): x is Approval => x.kind === 'approval' && x.approvalId === e.approvalId);
      const cur = i >= 0 ? items[i] : undefined;
      if (cur?.kind !== 'approval') return items;
      return replaceAt(items, i, { ...cur, decision: e.decision });
    }

    case 'turn.end': {
      const started = lastUserTs(items);
      const durationMs = started === undefined ? undefined : Math.max(0, ts - started);
      return cap([...closeStreaming(items), { ...base, kind: 'turnEnd', reason: e.reason, ...(durationMs !== undefined && { durationMs }) }]);
    }

    case 'error':
      return cap([...closeStreaming(items), { ...base, kind: 'error', text: e.message }]);

    case 'guard.block': {
      const i = findLast(items, (x): x is Extract<Item, { kind: 'guard' }> => x.kind === 'guard' && x.rule === e.rule && x.path === e.path && !x.released);
      const cur = i >= 0 ? items[i] : undefined;
      if (e.released) return cur?.kind === 'guard' ? replaceAt(items, i, { ...cur, released: true }) : items;
      return cap([...items, { ...base, kind: 'guard', rule: e.rule, path: e.path, released: false }]);
    }

    case 'guard.flag':
      return cap([...items, { ...base, kind: 'guardFlag', rule: e.rule, paths: e.paths }]);

    case 'receipt':
      return cap([...items, { ...base, kind: 'receipt', commands: e.commands, failed: e.failed, more: e.more, suspicious: e.suspicious ?? [], criteria: e.criteria ?? [] }]);

    case 'lead.status':
      return cap([...items, { ...base, kind: 'leadStatus', text: e.text, events: e.events, more: e.more }]);

    case 'usage':
    case 'context':
    case 'commands':
    case 'session':
    case 'status':
      return items;
  }
}

/** Converts one persisted row back to the event it came from (undefined for unknown kinds). */
export function storedToEvent(r: StoredItem): AgentEvent | undefined {
  const meta = (r.meta && typeof r.meta === 'object' ? r.meta : {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  switch (r.kind) {
    case 'user': {
      const thumbs = Array.isArray(meta['thumbs']) ? meta['thumbs'].filter((t): t is string => typeof t === 'string') : [];
      const from = MessageFromSchema.safeParse(meta['from']);
      return { type: 'user', text: r.text, ...(thumbs.length > 0 && { thumbs }), ...(from.success && { from: from.data }) };
    }
    case 'text':
      return { type: 'text.done', itemId: str(meta['itemId']), text: r.text };
    case 'tool.start':
      return { type: 'tool.start', itemId: str(meta['itemId']), name: r.text, input: meta['input'] };
    case 'tool.end':
      return { type: 'tool.end', itemId: str(meta['itemId']), ok: meta['ok'] !== false, output: r.text };
    case 'approval.request':
      return { type: 'approval.request', approvalId: str(meta['approvalId']), title: r.text, detail: str(meta['detail']), ...(Array.isArray(meta['actions']) && meta['actions'].includes('allow_always') && { actions: ['allow_always' as const] }) };
    case 'approval.resolved':
      return { type: 'approval.resolved', approvalId: str(meta['approvalId']), decision: r.text === 'allow' || r.text === 'allow_always' ? r.text : 'deny' };
    case 'turn.end': {
      const reason = meta['reason'];
      return { type: 'turn.end', reason: reason === 'interrupted' || reason === 'error' ? reason : 'completed', lastText: r.text };
    }
    case 'error':
      return { type: 'error', message: r.text };
    case 'guard':
      return { type: 'guard.block', rule: r.text, path: str(meta['path']), ...(meta['released'] === true && { released: true }) };
    case 'guardFlag':
      return { type: 'guard.flag', rule: r.text, paths: Array.isArray(meta['paths']) ? meta['paths'].filter((p): p is string => typeof p === 'string') : [] };
    case 'receipt': {
      const list = <T,>(v: unknown, s: { safeParse(x: unknown): { success: true; data: T } | { success: false } }): T[] =>
        Array.isArray(v) ? v.flatMap((x) => { const p = s.safeParse(x); return p.success ? [p.data] : []; }) : [];
      const num = (v: unknown): number => (typeof v === 'number' && v >= 0 ? Math.floor(v) : 0);
      const suspicious = list(meta['suspicious'], ReceiptSuspiciousSchema);
      const criteria = list(meta['criteria'], ReceiptCriterionSchema);
      return { type: 'receipt', commands: list(meta['commands'], ReceiptCommandSchema), failed: num(meta['failed']), more: num(meta['more']), ...(suspicious.length > 0 && { suspicious }), ...(criteria.length > 0 && { criteria }) };
    }
    case 'leadStatus': {
      const events = Array.isArray(meta['events']) ? meta['events'].flatMap((x) => { const p = LeadEventSchema.safeParse(x); return p.success ? [p.data] : []; }) : [];
      const more = typeof meta['more'] === 'number' && meta['more'] >= 0 ? Math.floor(meta['more']) : 0;
      return { type: 'lead.status', text: r.text, events, more };
    }
    default:
      return undefined;
  }
}

/** Builds the visible list from a page of persisted rows (ascending by seq). */
export function fromStored(rows: StoredItem[]): Item[] {
  let items: Item[] = [];
  for (const r of rows) {
    const e = storedToEvent(r);
    if (e) items = reduce(items, e, r.ts, r.seq);
  }
  return items;
}

/**
 * Events that arrived before the history response are already in it (the daemon persists before it
 * broadcasts and answers in order), except text deltas, which are never persisted.
 */
export function pendingAfterHistory(buffered: AgentEvent[], history: Item[]): AgentEvent[] {
  const done = new Set(history.flatMap((i) => (i.kind === 'assistant' ? [i.itemId] : [])));
  return buffered.filter((e) => e.type === 'text.delta' && !done.has(e.itemId));
}

/** Oldest persisted seq in the list (cursor for loading the previous page). */
export function oldestSeq(items: Item[]): number | undefined {
  for (const i of items) if (i.seq !== undefined) return i.seq;
  return undefined;
}

/** How close to the end (px) still counts as "at the bottom" of the transcript list. */
export const STICK_SLACK_PX = 40;

/**
 * Whether the list keeps following its end after a scroll event. Near the end it follows; away from it, it stops
 * only if the user moved up. A scroll event can arrive after more content was added below the position the list
 * was just moved to: that is the list growing, not the user leaving the bottom.
 */
export function followAfterScroll(was: boolean, prevTop: number, el: { scrollTop: number; scrollHeight: number; clientHeight: number }): boolean {
  if (el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK_PX) return true;
  return el.scrollTop < prevTop ? false : was;
}
