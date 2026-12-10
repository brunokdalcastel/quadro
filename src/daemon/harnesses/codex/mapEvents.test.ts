import { describe, expect, it } from 'vitest';
import { mapCodexNotification, newCodexState } from './mapEvents.js';

const run = (method: string, params: unknown, state = newCodexState()) => mapCodexNotification(method, params, state);

describe('mapCodexNotification', () => {
  it('turn/started -> working status and resets lastText', () => {
    const st = newCodexState();
    st.lastText = 'old';
    expect(run('turn/started', { turn: { id: 't1' } }, st)).toEqual([{ type: 'status', status: 'working' }]);
    expect(st.lastText).toBe('');
    expect(st.turnId).toBe('t1');
  });

  it('agentMessage delta -> text.delta; empty or malformed deltas are dropped', () => {
    expect(run('item/agentMessage/delta', { itemId: 'm1', delta: 'Hi' })).toEqual([{ type: 'text.delta', itemId: 'm1', delta: 'Hi' }]);
    expect(run('item/agentMessage/delta', { itemId: 'm1', delta: '' })).toEqual([]);
    expect(run('item/agentMessage/delta', { delta: 'x' })).toEqual([]);
  });

  it('agentMessage completed -> text.done and tracks lastText', () => {
    const st = newCodexState();
    const ev = run('item/completed', { item: { type: 'agentMessage', id: 'm1', text: 'done' } }, st);
    expect(ev).toEqual([{ type: 'text.done', itemId: 'm1', text: 'done' }]);
    expect(st.lastText).toBe('done');
    expect(run('item/completed', { item: { type: 'agentMessage', id: 'm2', text: '' } }, st)).toEqual([]);
  });

  it('userMessage and reasoning items produce nothing', () => {
    expect(run('item/started', { item: { type: 'userMessage', id: 'u', content: [] } })).toEqual([]);
    expect(run('item/completed', { item: { type: 'reasoning', id: 'r', summary: [], content: [] } })).toEqual([]);
  });

  it('commandExecution start/end', () => {
    expect(run('item/started', { item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: 'C:\\p' } })).toEqual([
      { type: 'tool.start', itemId: 'c1', name: 'shell', input: { command: 'ls', cwd: 'C:\\p' } },
    ]);
    expect(
      run('item/completed', { item: { type: 'commandExecution', id: 'c1', status: 'completed', exitCode: 0, aggregatedOutput: 'ok' } }),
    ).toEqual([{ type: 'tool.end', itemId: 'c1', ok: true, output: 'ok', exitCode: 0 }]);
    expect(
      run('item/completed', { item: { type: 'commandExecution', id: 'c1', status: 'completed', exitCode: 2, aggregatedOutput: null } }),
    ).toEqual([{ type: 'tool.end', itemId: 'c1', ok: false, exitCode: 2 }]);
    expect(
      run('item/completed', { item: { type: 'commandExecution', id: 'c1', status: 'declined', exitCode: null, aggregatedOutput: null } }),
    ).toEqual([{ type: 'tool.end', itemId: 'c1', ok: false, output: 'declined' }]);
  });

  it('caps long command output at 4 KB', () => {
    const [ev] = run('item/completed', {
      item: { type: 'commandExecution', id: 'c', status: 'completed', exitCode: 0, aggregatedOutput: 'x'.repeat(10_000) },
    });
    expect(ev?.type === 'tool.end' && ev.output?.length).toBe(4096 + 3);
  });

  it('fileChange start lists files; end reflects status', () => {
    const item = { type: 'fileChange', id: 'f1', changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: '' }], status: 'completed' };
    expect(run('item/started', { item })).toEqual([
      { type: 'tool.start', itemId: 'f1', name: 'apply_patch', input: { files: [{ path: 'a.txt', kind: 'add' }] } },
    ]);
    expect(run('item/completed', { item })).toEqual([{ type: 'tool.end', itemId: 'f1', ok: true }]);
    expect(run('item/completed', { item: { ...item, status: 'declined' } })).toEqual([
      { type: 'tool.end', itemId: 'f1', ok: false, output: 'declined' },
    ]);
  });

  it('mcpToolCall names the tool server.tool and extracts text output or error', () => {
    const base = { type: 'mcpToolCall', id: 'k1', server: 'quadro', tool: 'ping', arguments: { x: 1 } };
    expect(run('item/started', { item: base })).toEqual([{ type: 'tool.start', itemId: 'k1', name: 'quadro.ping', input: { x: 1 } }]);
    expect(
      run('item/completed', { item: { ...base, status: 'completed', error: null, result: { content: [{ type: 'text', text: 'pong' }] } } }),
    ).toEqual([{ type: 'tool.end', itemId: 'k1', ok: true, output: 'pong' }]);
    expect(run('item/completed', { item: { ...base, status: 'failed', error: { message: 'bad' }, result: null } })).toEqual([
      { type: 'tool.end', itemId: 'k1', ok: false, output: 'bad' },
    ]);
  });

  it('turn/completed -> turn.end (+usage) then idle', () => {
    const st = newCodexState();
    st.lastText = 'final';
    run('thread/tokenUsage/updated', { tokenUsage: { total: { n: 1 } } }, st);
    expect(run('turn/completed', { turn: { id: 't', status: 'completed' } }, st)).toEqual([
      { type: 'turn.end', reason: 'completed', lastText: 'final', usage: { total: { n: 1 } } },
      { type: 'status', status: 'idle' },
    ]);
  });

  it('thread/tokenUsage/updated -> context from last.inputTokens and the model window (0.9)', () => {
    const last = { totalTokens: 22_047, inputTokens: 22_042, cachedInputTokens: 20_608, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0 };
    expect(run('thread/tokenUsage/updated', { tokenUsage: { total: last, last, modelContextWindow: 258_400 } })).toEqual([
      { type: 'context', used: 22_042, size: 258_400 },
    ]);
    expect(run('thread/tokenUsage/updated', { tokenUsage: { total: last, last, modelContextWindow: null } })).toEqual([{ type: 'context', used: 22_042 }]);
    expect(run('thread/tokenUsage/updated', { tokenUsage: { total: { n: 1 } } })).toEqual([]);
  });

  it('turn/completed with interrupted and failed statuses', () => {
    expect(run('turn/completed', { turn: { status: 'interrupted' } })[0]).toMatchObject({ type: 'turn.end', reason: 'interrupted' });
    const failed = run('turn/completed', { turn: { status: 'failed', error: { message: 'rate limit' } } });
    expect(failed[0]).toEqual({ type: 'error', message: 'rate limit', reason: 'quota' });
    expect(failed[1]).toMatchObject({ type: 'turn.end', reason: 'error' });
    const other = run('turn/completed', { turn: { status: 'failed', error: { message: 'sandbox denied' } } });
    expect(other[0]).toEqual({ type: 'error', message: 'sandbox denied' });
  });

  it('a usage-limit failure is a quota error, with resetsAt from the last rate limits (B4)', () => {
    const state = newCodexState();
    const now = 1_800_000_000_000;
    mapCodexNotification('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_800_000_600 } } }, state, now);
    const out = mapCodexNotification('turn/completed', { turn: { status: 'failed', error: { message: 'something failed', codexErrorInfo: 'usageLimitExceeded' } } }, state, now);
    expect(out[0]).toEqual({ type: 'error', message: 'something failed', reason: 'quota', resetsAt: 1_800_000_600 });
  });

  it('error notification is dropped when willRetry', () => {
    expect(run('error', { willRetry: true, error: { message: 'x' } })).toEqual([]);
    expect(run('error', { willRetry: false, error: { message: 'x' } })).toEqual([{ type: 'error', message: 'x' }]);
  });

  it('ignores unknown methods and non-object params', () => {
    expect(run('thread/started', { thread: {} })).toEqual([]);
    expect(run('item/started', null)).toEqual([]);
    expect(run('item/started', { item: 'nope' })).toEqual([]);
  });
});
