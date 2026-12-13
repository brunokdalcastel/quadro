import { useCallback, useEffect, useRef, useState, type UIEvent } from 'react';
import type { ContextFill } from './ContextMeter.js';
import type { AgentEvent, AgentStatus, Decision } from '../../../shared/types.js';
import { daemon } from '../../daemon/client.js';
import { useStore } from '../../state/store.js';
import type { OutgoingImage } from './Composer.js';
import { followAfterScroll, fromStored, oldestSeq, pendingAfterHistory, reduce, type Item } from './transcriptModel.js';

const PAGE = 200;
/** Pages a search result may load to reach its item (10 000 items). */
const REVEAL_MAX_PAGES = 50;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface TranscriptOptions {
  /**
   * When to start a stopped agent after loading: `new` = only a brand-new pane (no history, no session);
   * `always` = whenever it is stopped (the coordinator bar resumes its conversation on open).
   */
  autoStart: 'new' | 'always';
  /** Session id known for the pane (brand-new detection). */
  sessionId: string | undefined;
}

/**
 * Live transcript of an agent pane: subscribes before loading history (so nothing is lost),
 * pages older items on scroll-up and keeps the list stuck to the bottom while the user is there.
 */
export function useTranscript(paneId: string, { autoStart, sessionId }: TranscriptOptions) {
  const setError = useStore((s) => s.setError);
  const connected = useStore((s) => s.connection === 'connected');
  const [items, setItems] = useState<Item[]>([]);
  const [status, setStatus] = useState<AgentStatus>('starting');
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [context, setContext] = useState<ContextFill | undefined>();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** scrollTop at the previous scroll event: telling the user scrolling up from content arriving below. */
  const lastTop = useRef(0);
  const loadingMore = useRef(false);
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;
  const hasMoreRef = useRef(false);
  hasMoreRef.current = hasMore;

  const apply = useCallback((e: AgentEvent, seq?: number) => {
    if (e.type === 'status') setStatus(e.status);
    if (e.type === 'context') setContext({ used: e.used, ...(e.size !== undefined && { size: e.size }) });
    if (e.type === 'approval.request') setPending((p) => new Set(p).add(e.approvalId));
    if (e.type === 'approval.resolved')
      setPending((p) => {
        const n = new Set(p);
        n.delete(e.approvalId);
        return n;
      });
    setItems((cur) => reduce(cur, e, Date.now(), seq));
  }, []);

  // Subscribe first, buffer, load history, then flush what is not already in it.
  useEffect(() => {
    let cancelled = false;
    let buffer: AgentEvent[] | undefined = [];
    setReady(false);
    const off = daemon.on('agent.event', ({ paneId: id, event, seq }) => {
      if (id !== paneId) return;
      if (buffer) buffer.push(event);
      else apply(event, seq);
    });
    void (async () => {
      try {
        const r = await daemon.call('agent.transcript', { paneId, limit: PAGE });
        if (cancelled) return;
        const history = fromStored(r.items);
        const buffered = buffer ?? [];
        buffer = undefined;
        setStatus(r.status);
        setPending(new Set(r.pendingApprovals.map((a) => a.approvalId)));
        const lastCtx = buffered.filter((e) => e.type === 'context').at(-1);
        setContext(lastCtx?.type === 'context' ? { used: lastCtx.used, ...(lastCtx.size !== undefined && { size: lastCtx.size }) } : r.context);
        setHasMore(r.items.length === PAGE);
        let list = history;
        for (const e of pendingAfterHistory(buffered, history)) list = reduce(list, e);
        const lastStatus = buffered.filter((e) => e.type === 'status').at(-1);
        const now = lastStatus?.type === 'status' ? lastStatus.status : r.status;
        setStatus(now);
        setItems(list);
        setReady(true);
        const fresh = r.items.length === 0 && sessionId === undefined;
        if (now === 'exited' && (autoStart === 'always' || fresh)) {
          await daemon.call('agent.start', { paneId }).catch((e) => setError(errMsg(e)));
        }
      } catch (e) {
        if (!cancelled) setError(errMsg(e));
      }
    })();
    return () => {
      cancelled = true;
      off();
    };
    // Reloads the transcript after the daemon connection came back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, connected]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  // The fill belongs to one session: a cleared conversation (no session) or another session (resume, CLI swap) drops it.
  // A brand-new session (none -> id) keeps it, since its first fill may already be here.
  const prevSession = useRef(sessionId);
  useEffect(() => {
    const prev = prevSession.current;
    prevSession.current = sessionId;
    if (sessionId === undefined || (prev !== undefined && prev !== sessionId)) setContext(undefined);
  }, [sessionId]);

  // The list also changes size without new items: the composer grows (an attached image, a long draft), code blocks
  // and images finish rendering, a tool group expands. While the user is at the bottom, stay there.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const follow = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    follow.observe(el);
    for (const child of Array.from(el.children)) follow.observe(child);
    const rows = new MutationObserver((changes) => {
      for (const c of changes) for (const n of Array.from(c.addedNodes)) if (n instanceof Element) follow.observe(n);
    });
    rows.observe(el, { childList: true });
    return () => {
      follow.disconnect();
      rows.disconnect();
    };
  }, [paneId]);

  /** Loads the page before the oldest loaded item; resolves with what came back (undefined if nothing was asked). */
  const loadOlder = async (): Promise<{ oldest: number | undefined; more: boolean } | undefined> => {
    const before = oldestSeq(itemsRef.current);
    if (loadingMore.current || before === undefined) return undefined;
    loadingMore.current = true;
    const el = scroller.current;
    const prevHeight = el?.scrollHeight ?? 0;
    try {
      const r = await daemon.call('agent.transcript', { paneId, beforeSeq: before, limit: PAGE });
      const more = r.items.length === PAGE;
      setHasMore(more);
      const older = fromStored(r.items);
      itemsRef.current = [...older, ...itemsRef.current];
      setItems((cur) => [...older, ...cur]);
      requestAnimationFrame(() => {
        if (el) el.scrollTop += el.scrollHeight - prevHeight;
      });
      return { oldest: r.items[0]?.seq ?? before, more };
    } catch (e) {
      setError(errMsg(e));
      return { oldest: before, more: false };
    } finally {
      loadingMore.current = false;
    }
  };

  /**
   * Pages back until the item `seq` is loaded (search results): at most `REVEAL_MAX_PAGES` pages. Stops following
   * the bottom so the item stays in view. Resolves false when the history ends before it.
   */
  const loadUntil = async (seq: number): Promise<boolean> => {
    stick.current = false;
    let more = hasMoreRef.current;
    for (let page = 0; page < REVEAL_MAX_PAGES; page++) {
      const oldest = oldestSeq(itemsRef.current);
      if (oldest === undefined || oldest <= seq) return true;
      if (!more) return false;
      const r = await loadOlder();
      if (r === undefined) await new Promise((ok) => setTimeout(ok, 50)); // another page load is running
      else more = r.more;
    }
    return (oldestSeq(itemsRef.current) ?? Infinity) <= seq;
  };

  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    const el = e.currentTarget;
    stick.current = followAfterScroll(stick.current, lastTop.current, el);
    lastTop.current = el.scrollTop;
    if (el.scrollTop < 60 && hasMore) void loadOlder();
  };

  /** Sends a user message; rejects (after showing the error) so the caller can restore the draft. */
  const send = async (text: string, images: OutgoingImage[]): Promise<void> => {
    stick.current = true;
    try {
      await daemon.call('agent.send', { paneId, text, ...(images.length > 0 && { images }) });
    } catch (e) {
      setError(errMsg(e));
      throw e;
    }
  };

  const decide = (approvalId: string, decision: Decision): void =>
    void daemon.call('agent.approve', { paneId, approvalId, decision }).catch((e) => setError(errMsg(e)));

  const interrupt = (): void => void daemon.call('agent.interrupt', { paneId }).catch((e) => setError(errMsg(e)));

  const restart = (): void => {
    void (async () => {
      try {
        await daemon.call('agent.stop', { paneId });
        await daemon.call('agent.start', { paneId });
      } catch (e) {
        setError(errMsg(e));
      }
    })();
  };

  const busy = status === 'working' || status === 'awaiting_approval' || status === 'starting';
  const live = status !== 'exited' && status !== 'error';
  const canSend = ready && live && status !== 'starting';

  return { items, status, pending, ready, hasMore, scroller, onScroll, loadUntil, send, decide, interrupt, restart, busy, canSend, context };
}
