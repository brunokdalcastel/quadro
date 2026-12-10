import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../types.js';
import { claudeContextUsed, claudeContextWindow, mapClaudeLine, newClaudeState, parseClaudeExitCode } from './claudeEvents.js';

const dir = resolve(import.meta.dirname, '..', '..', '..', '..', 'tests', 'fixtures', 'claude');

function run(name: string): AgentEvent[] {
  const state = newClaudeState();
  return readFileSync(join(dir, `${name}.ndjson`), 'utf8')
    .trim()
    .split('\n')
    .flatMap((l) => mapClaudeLine(JSON.parse(l), state));
}
const types = (evs: AgentEvent[]) => evs.map((e) => e.type);

describe('mapClaudeLine with real fixtures', () => {
  it('simple turn: session, deltas, text.done, turn.end, idle', () => {
    const evs = run('simple');
    expect(evs[0]).toMatchObject({ type: 'session', model: expect.any(String) });
    const deltas = evs.filter((e): e is Extract<AgentEvent, { type: 'text.delta' }> => e.type === 'text.delta');
    const done = evs.find((e): e is Extract<AgentEvent, { type: 'text.done' }> => e.type === 'text.done');
    expect(deltas.length).toBeGreaterThan(0);
    expect(done).toBeDefined();
    expect(deltas.every((d) => d.itemId === done?.itemId)).toBe(true);
    expect(deltas.map((d) => d.delta).join('')).toBe(done?.text);
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ reason: 'completed', lastText: done?.text });
    expect(evs.at(-1)).toEqual({ type: 'status', status: 'idle' });
  });

  it('tool turn: tool.start then tool.end with the same id, then turn.end', () => {
    const evs = run('tool');
    const start = evs.find((e): e is Extract<AgentEvent, { type: 'tool.start' }> => e.type === 'tool.start');
    const end = evs.find((e): e is Extract<AgentEvent, { type: 'tool.end' }> => e.type === 'tool.end');
    expect(start).toMatchObject({ name: 'Bash', input: { command: expect.any(String) } });
    expect(end).toMatchObject({ itemId: start?.itemId, ok: true });
    expect(types(evs).indexOf('tool.start')).toBeLessThan(types(evs).indexOf('tool.end'));
    expect(types(evs).indexOf('tool.end')).toBeLessThan(types(evs).indexOf('turn.end'));
    expect(evs.some((e) => e.type === 'error')).toBe(false);
  });

  it('error turn: error event and turn.end with reason error', () => {
    const evs = run('error');
    expect(types(evs)).toContain('error');
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ reason: 'error' });
    expect(evs.at(-1)).toEqual({ type: 'status', status: 'idle' });
  });
});

describe('context meter (0.9)', () => {
  it('real fixture: context = input + cache read + cache write of the assistant message, once per change', () => {
    const ctx = run('simple').filter((e) => e.type === 'context');
    expect(ctx[0]).toEqual({ type: 'context', used: 2 + 20603 + 17140 });
    expect(ctx).toHaveLength(1);
  });

  it('result adds the window of the main model and repeats the last fill', () => {
    const s = newClaudeState();
    const usage = { input_tokens: 10, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 2_000, output_tokens: 7 };
    expect(mapClaudeLine({ type: 'assistant', message: { content: [], usage } }, s)).toEqual([{ type: 'context', used: 52_010 }]);
    const evs = mapClaudeLine(
      {
        type: 'result',
        subtype: 'success',
        result: 'ok',
        modelUsage: {
          'claude-haiku-5-5': { inputTokens: 300, cacheReadInputTokens: 0, contextWindow: 200_000 },
          'claude-opus-5-5': { inputTokens: 10, cacheReadInputTokens: 50_000, cacheCreationInputTokens: 2_000, contextWindow: 1_000_000 },
        },
      },
      s,
    );
    expect(evs[0]).toEqual({ type: 'context', used: 52_010, size: 1_000_000 });
  });

  it('ignores subagent requests and messages without usage', () => {
    const s = newClaudeState();
    const usage = { input_tokens: 99_000 };
    expect(mapClaudeLine({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [], usage } }, s)).toEqual([]);
    expect(mapClaudeLine({ type: 'assistant', message: { content: [] } }, s)).toEqual([]);
    expect(mapClaudeLine({ type: 'result', subtype: 'success', result: '', modelUsage: { m: { contextWindow: 1 } } }, s).some((e) => e.type === 'context')).toBe(false);
  });

  it('helpers reject malformed input', () => {
    expect(claudeContextUsed(undefined)).toBeUndefined();
    expect(claudeContextUsed({ input_tokens: 0 })).toBeUndefined();
    expect(claudeContextUsed({ input_tokens: 'x', cache_read_input_tokens: 5 })).toBe(5);
    expect(claudeContextWindow(null)).toBeUndefined();
    expect(claudeContextWindow({ m: { inputTokens: 5 } })).toBeUndefined();
  });
});

describe('mapClaudeLine edge cases', () => {
  it('ignores junk and unknown types', () => {
    const s = newClaudeState();
    expect(mapClaudeLine(null, s)).toEqual([]);
    expect(mapClaudeLine('x', s)).toEqual([]);
    expect(mapClaudeLine({ type: 'rate_limit_event' }, s)).toEqual([]);
    expect(mapClaudeLine({ type: 'system', subtype: 'status' }, s)).toEqual([]);
  });

  it('reports a failing quadro MCP server on init', () => {
    const evs = mapClaudeLine(
      {
        type: 'system',
        subtype: 'init',
        session_id: 's1',
        mcp_servers: [
          { name: 'quadro', status: 'failed' },
          { name: 'other', status: 'failed' },
        ],
      },
      newClaudeState(),
    );
    expect(evs.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(evs[0]).toEqual({ type: 'session', sessionId: 's1' });
  });

  it('maps an aborted result to interrupted, without an error event', () => {
    const evs = mapClaudeLine(
      { type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' },
      newClaudeState(),
    );
    expect(evs.find((e) => e.type === 'turn.end')).toMatchObject({ reason: 'interrupted' });
    expect(evs.some((e) => e.type === 'error')).toBe(false);
  });

  it('flattens array tool_result content, flags errors and caps output', () => {
    const evs = mapClaudeLine(
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              is_error: true,
              content: [
                { type: 'text', text: 'a' },
                { type: 'text', text: 'b' },
              ],
            },
          ],
        },
      },
      newClaudeState(),
    );
    expect(evs).toEqual([{ type: 'tool.end', itemId: 't1', ok: false, output: 'a\nb' }]);
    const big = mapClaudeLine(
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'z'.repeat(100_000) }] } },
      newClaudeState(),
    );
    expect((big[0] as { output: string }).output.length).toBeLessThan(20_000);
  });

  it('text.done without prior stream events still gets an id', () => {
    const evs = mapClaudeLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }, newClaudeState());
    expect(evs).toEqual([{ type: 'text.done', itemId: 't1', text: 'hi' }]);
  });
});

describe('quota errors (B4)', () => {
  const now = 1_800_000_000_000;
  const full = { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', utilization: 1, resetsAt: 1_800_003_600 } };

  it('a failed turn right after a full window is a quota error with resetsAt', () => {
    const s = newClaudeState();
    mapClaudeLine(full, s, now);
    const out = mapClaudeLine({ type: 'result', subtype: 'success', is_error: true, result: 'Request failed' }, s, now + 5_000);
    expect(out[0]).toEqual({ type: 'error', message: 'Request failed', reason: 'quota', resetsAt: 1_800_003_600 });
  });

  it('the limit text alone is enough; an ordinary failure is not quota', () => {
    const s = newClaudeState();
    expect(mapClaudeLine({ type: 'result', is_error: true, result: "You've hit your limit · resets 3pm" }, s, now)[0]).toMatchObject({ type: 'error', reason: 'quota' });
    expect(mapClaudeLine({ type: 'result', is_error: true, result: 'tool crashed' }, newClaudeState(), now)[0]).toEqual({ type: 'error', message: 'tool crashed' });
  });
});

describe('slash commands', () => {
  it('init lists names without terminal-only and internal ones; commands_changed brings descriptions', () => {
    const state = newClaudeState();
    const init = mapClaudeLine(
      {
        type: 'system',
        subtype: 'init',
        session_id: 's1',
        slash_commands: ['grilling', 'doctor', '__remote', 'compact', 'grilling'],
        terminal_slash_commands: ['doctor'],
      },
      state,
    );
    expect(init).toContainEqual({ type: 'commands', commands: [{ name: 'grilling' }, { name: 'compact' }] });
    const changed = mapClaudeLine(
      {
        type: 'system',
        subtype: 'commands_changed',
        commands: [
          { name: 'grilling', description: 'Grill the user. (user)', argumentHint: '' },
          { name: 'doctor', description: 'x' },
          { name: 'review', description: 'Review a PR', argumentHint: '<pr>' },
          { description: 'no name' },
        ],
      },
      state,
    );
    expect(changed).toEqual([
      {
        type: 'commands',
        commands: [
          { name: 'grilling', description: 'Grill the user. (user)' },
          { name: 'review', description: 'Review a PR', argumentHint: '<pr>' },
        ],
      },
    ]);
  });

  it('emits nothing when init has no slash_commands', () => {
    const evs = mapClaudeLine({ type: 'system', subtype: 'init', session_id: 's1' }, newClaudeState());
    expect(evs.some((e) => e.type === 'commands')).toBe(false);
  });
});

describe('exit code of Bash calls', () => {
  it('parseClaudeExitCode follows the spike format', () => {
    expect(parseClaudeExitCode('Exit code 3\nout', true)).toBe(3);
    expect(parseClaudeExitCode('Exit code 127', true)).toBe(127);
    expect(parseClaudeExitCode('out', false)).toBe(0);
    expect(parseClaudeExitCode('Permission to use Bash with command x has been denied.', true)).toBeUndefined();
    expect(parseClaudeExitCode('some Exit code 3 inside', false)).toBe(0);
  });

  const use = (id: string, name: string): unknown => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { command: 'x' } }] } });
  const result = (id: string, content: string, isError: boolean): unknown => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });

  it('adds exitCode only to the end of a Bash call', () => {
    const s = newClaudeState();
    mapClaudeLine(use('b1', 'Bash'), s);
    mapClaudeLine(use('r1', 'Read'), s);
    expect(mapClaudeLine(result('b1', 'Exit code 3\nboom', true), s)).toEqual([{ type: 'tool.end', itemId: 'b1', ok: false, output: 'Exit code 3\nboom', exitCode: 3 }]);
    expect(mapClaudeLine(result('r1', 'text', false), s)).toEqual([{ type: 'tool.end', itemId: 'r1', ok: true, output: 'text' }]);
  });

  it('a Bash call that succeeded exits 0; a denied one has no code', () => {
    const s = newClaudeState();
    mapClaudeLine(use('b1', 'Bash'), s);
    mapClaudeLine(use('b2', 'Bash'), s);
    expect(mapClaudeLine(result('b1', 'hi', false), s)[0]).toMatchObject({ ok: true, exitCode: 0 });
    const denied = mapClaudeLine(result('b2', 'Permission to use Bash with command x has been denied.', true), s)[0];
    expect(denied).toMatchObject({ ok: false });
    expect(denied && 'exitCode' in denied).toBe(false);
  });
});
