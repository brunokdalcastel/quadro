import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { finishAgyTurn, flushText, mapAgyUpdate, newAgyState, parseAgyModels } from './mapUpdates.js';

const chunk = (text: string, messageId?: string): SessionUpdate => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text },
  ...(messageId !== undefined && { messageId }),
});

describe('mapAgyUpdate', () => {
  it('streams message chunks as deltas of one item and closes it on flush', () => {
    const s = newAgyState();
    const a = mapAgyUpdate(chunk('Ol'), s);
    const b = mapAgyUpdate(chunk('á!'), s);
    expect(a).toEqual([{ type: 'text.delta', itemId: 'msg_1', delta: 'Ol' }]);
    expect(b).toEqual([{ type: 'text.delta', itemId: 'msg_1', delta: 'á!' }]);
    expect(flushText(s)).toEqual([{ type: 'text.done', itemId: 'msg_1', text: 'Olá!' }]);
    expect(flushText(s)).toEqual([]);
  });

  it('starts a new item when the agent messageId changes', () => {
    const s = newAgyState();
    mapAgyUpdate(chunk('one', 'm1'), s);
    const ev = mapAgyUpdate(chunk('two', 'm2'), s);
    expect(ev.map((e) => e.type)).toEqual(['text.done', 'text.delta']);
    expect(ev[1]).toMatchObject({ itemId: 'msg_2' });
  });

  it('ignores thoughts and housekeeping updates', () => {
    const s = newAgyState();
    expect(mapAgyUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }, s)).toEqual([]);
    expect(mapAgyUpdate({ sessionUpdate: 'session_info_update', title: 't' }, s)).toEqual([]);
    expect(mapAgyUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [] }, s)).toEqual([]);
  });

  it('maps a tool call lifecycle and flushes text before the tool', () => {
    const s = newAgyState();
    mapAgyUpdate(chunk('running'), s);
    const start = mapAgyUpdate(
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'echo hi', name: 'run_command', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'echo hi' } },
      s,
    );
    expect(start.map((e) => e.type)).toEqual(['text.done', 'tool.start']);
    expect(start[1]).toMatchObject({ itemId: 't1', name: 'run_command', input: { CommandLine: 'echo hi' } });
    expect(mapAgyUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'pending' }, s)).toEqual([]);
    const end = mapAgyUpdate(
      { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi\n' } }] },
      s,
    );
    expect(end).toEqual([{ type: 'tool.end', itemId: 't1', ok: true, output: 'hi\n' }]);
    expect(mapAgyUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }, s)).toEqual([]);
  });

  it('synthesizes tool.start for an update without a prior tool_call and reports failures', () => {
    const s = newAgyState();
    const ev = mapAgyUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'failed', kind: 'edit' }, s);
    expect(ev).toEqual([
      { type: 'tool.start', itemId: 'x', name: 'edit', input: {} },
      { type: 'tool.end', itemId: 'x', ok: false },
    ]);
  });

  it('caps long tool output', () => {
    const s = newAgyState();
    const ev = mapAgyUpdate(
      { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'big', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'x'.repeat(10_000) } }] },
      s,
    );
    const end = ev.find((e) => e.type === 'tool.end');
    expect(end && end.type === 'tool.end' && (end.output?.length ?? 0)).toBeLessThan(4200);
  });

  it('summarizes a plan as one text item', () => {
    const s = newAgyState();
    const ev = mapAgyUpdate(
      { sessionUpdate: 'plan', entries: [{ content: 'a', priority: 'high', status: 'completed' }, { content: 'b', priority: 'low', status: 'pending' }] },
      s,
    );
    expect(ev).toEqual([{ type: 'text.done', itemId: 'plan_1', text: 'Plan:\n- [x] a\n- [ ] b' }]);
  });
});

describe('usage_update (0.9)', () => {
  it('emits the global context meter and the pane context event', () => {
    const s = newAgyState();
    const ev = mapAgyUpdate({ sessionUpdate: 'usage_update', used: 30_000, size: 100_000 }, s);
    expect(ev.map((e) => e.type)).toEqual(['usage', 'context']);
    expect(ev[1]).toEqual({ type: 'context', used: 30_000, size: 100_000 });
  });
});

describe('finishAgyTurn', () => {
  it('ends a completed turn with the last text and usage', () => {
    const s = newAgyState();
    mapAgyUpdate(chunk('final'), s);
    mapAgyUpdate({ sessionUpdate: 'usage_update', used: 5, size: 100 }, s);
    const ev = finishAgyTurn(s, 'end_turn');
    expect(ev.map((e) => e.type)).toEqual(['text.done', 'turn.end', 'status']);
    expect(ev[1]).toEqual({ type: 'turn.end', reason: 'completed', lastText: 'final', usage: { used: 5, size: 100 } });
    expect(s.lastText).toBe('');
  });

  it('maps cancelled to interrupted and closes open tools', () => {
    const s = newAgyState();
    mapAgyUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'x', status: 'in_progress' }, s);
    const ev = finishAgyTurn(s, 'cancelled');
    expect(ev[0]).toEqual({ type: 'tool.end', itemId: 't', ok: false, output: 'cancelled' });
    expect(ev.find((e) => e.type === 'turn.end')).toMatchObject({ reason: 'interrupted' });
  });

  it('maps refusals to an error turn', () => {
    const ev = finishAgyTurn(newAgyState(), 'refusal');
    expect(ev[0]).toMatchObject({ type: 'error' });
    expect(ev.find((e) => e.type === 'turn.end')).toMatchObject({ reason: 'error' });
  });

  it('prefers the usage passed by the prompt response', () => {
    const ev = finishAgyTurn(newAgyState(), 'end_turn', { totalTokens: 9 });
    expect(ev.find((e) => e.type === 'turn.end')).toMatchObject({ usage: { totalTokens: 9 } });
  });
});

describe('parseAgyModels', () => {
  it('reads tab-separated ids and skips the banner', () => {
    const out = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\r\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n';
    expect(parseAgyModels(out)).toEqual(['gemini-4-neon-high', 'claude-opus-5-5-low']);
    expect(parseAgyModels('')).toEqual([]);
  });
});
