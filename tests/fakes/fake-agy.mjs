// Fake `agy acp` for tests: an ACP agent (stable v1) over NDJSON on stdin/stdout.
// FAKE_MODE: simple (default) | approval | slow
//  - simple    streams two message chunks, ends the turn (usage included)
//  - approval  runs a tool that needs session/request_permission; runs or rejects by the answer
//  - slow      streams chunks until session/cancel
// FAKE_AGY_LOG (optional): path of a JSONL file where the fake records what it received.
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk';

const mode = process.env.FAKE_MODE ?? 'simple';
const logPath = process.env.FAKE_AGY_LOG;
const record = (kind, data) => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify({ kind, ...data })}\n`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

record('argv', { args: process.argv.slice(2), token: process.env.QUADRO_PANE_TOKEN ?? null });

const sessions = new Map();
const cancelled = new Set();

const update = (ctx, sessionId, u) => ctx.client.notify(methods.client.session.update, { sessionId, update: u });
const text = (t) => ({ type: 'text', text: t });

const app = agent({ name: 'fake-agy' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: {} },
    agentInfo: { name: 'Fake Antigravity', version: '0.0.0' },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, (ctx) => {
    const sessionId = `fake-${randomUUID()}`;
    sessions.set(sessionId, { cwd: ctx.params.cwd });
    record('session/new', { cwd: ctx.params.cwd, mcpServers: ctx.params.mcpServers });
    return { sessionId };
  })
  .onRequest(methods.agent.session.load, async (ctx) => {
    const { sessionId } = ctx.params;
    record('session/load', { sessionId, mcpServers: ctx.params.mcpServers });
    if (!sessionId.startsWith('fake-')) throw RequestError.invalidParams(undefined, `unknown session ${sessionId}`);
    sessions.set(sessionId, { cwd: ctx.params.cwd });
    // Like the real agy: history is replayed as updates before the response.
    await update(ctx, sessionId, { sessionUpdate: 'user_message_chunk', content: text('old question') });
    await update(ctx, sessionId, { sessionUpdate: 'agent_message_chunk', content: text('old answer') });
    return {};
  })
  .onRequest(methods.agent.session.setMode, (ctx) => {
    record('session/set_mode', { modeId: ctx.params.modeId });
    return {};
  })
  .onRequest('session/set_model', { parse: (p) => p }, (ctx) => {
    record('session/set_model', { modelId: ctx.params.modelId });
    return {};
  })
  .onNotification(methods.agent.session.cancel, (ctx) => {
    cancelled.add(ctx.params.sessionId);
  })
  .onRequest(methods.agent.session.prompt, async (ctx) => {
    const { sessionId, prompt } = ctx.params;
    const promptText = prompt.map((b) => (b.type === 'text' ? b.text : '')).join('');
    record('prompt', { text: promptText });
    cancelled.delete(sessionId);

    if (mode === 'slow') {
      for (let i = 0; i < 300 && !cancelled.has(sessionId); i++) {
        await update(ctx, sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`${i} `) });
        await sleep(40);
      }
      return { stopReason: cancelled.has(sessionId) ? 'cancelled' : 'end_turn' };
    }

    if (mode === 'approval') {
      const toolCallId = `tool-${randomUUID()}`;
      const base = { toolCallId, title: 'echo hi', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'echo hi' } };
      await update(ctx, sessionId, { sessionUpdate: 'tool_call', ...base, status: 'in_progress' });
      const res = await ctx.client.request(methods.client.session.requestPermission, {
        sessionId,
        toolCall: { ...base, status: 'pending' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      });
      const ok = res.outcome.outcome === 'selected' && res.outcome.optionId === 'allow';
      record('permission', { outcome: res.outcome });
      await update(ctx, sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: ok ? 'completed' : 'failed',
        content: [{ type: 'content', content: text(ok ? 'hi\n' : 'denied') }],
      });
      await update(ctx, sessionId, { sessionUpdate: 'agent_message_chunk', content: text(ok ? 'command ran' : 'command denied') });
      return { stopReason: 'end_turn' };
    }

    await update(ctx, sessionId, { sessionUpdate: 'agent_thought_chunk', content: text('thinking...') });
    await update(ctx, sessionId, { sessionUpdate: 'agent_message_chunk', content: text('Oi do ') });
    await update(ctx, sessionId, { sessionUpdate: 'agent_message_chunk', content: text('agy') });
    await update(ctx, sessionId, { sessionUpdate: 'usage_update', used: 7, size: 1000 });
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
