// Fake `claude -p` for tests. Speaks stream-json on stdin/stdout like claude 2.1.x.
// FAKE_MODE: simple (default) | tool | error | slow | edit | args  (a user message containing `[fake:<mode>]` overrides it for that turn)
//  - simple/error replay tests/fixtures/claude/{simple,error}.ndjson
//  - tool    calls the real quadro MCP server's permission_prompt (from --mcp-config), then answers
//  - slow    streams text until interrupted (control_request) or 30 s pass
//  - quota / quotaerr  report the 5 h window at 95% (turn completes) / 100% (turn fails with the limit text)
//  - denied  tries to Edit tests/billing.test.ts and gets Claude's deny-rule refusal back (protected paths, 0.8)
//  - bash    runs `npm test` through Bash, which fails with the CLI's "Exit code 3" text (command receipt, 0.8)
//  - handoff ends with a '## Handoff' block (status partial, one decision, one question)
//  - connector calls call_connector("fake", "write_thing") through the quadro MCP server (0.11)
//  - edit    rewrites base.txt and creates fake-new.txt in its cwd ("Mudanças" tab), then answers
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));
const defaultMode = process.env.FAKE_MODE ?? 'simple';
const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const sessionId = argOf('--resume') ?? randomUUID();
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let initDone = false;
let interrupted = false;
let busy = false;
const queue = [];

function init(mcpStatus) {
  if (initDone) return;
  initDone = true;
  out({
    type: 'system',
    subtype: 'init',
    cwd: process.cwd(),
    session_id: sessionId,
    model: argOf('--model') ?? 'fake-model',
    permissionMode: 'default',
    tools: [],
    mcp_servers: mcpStatus ? [{ name: 'quadro', status: mcpStatus }] : [],
    ...SLASH,
  });
  commandsChanged();
}

const SLASH = { slash_commands: ['fake-skill', 'review', 'doctor'], terminal_slash_commands: ['doctor'] };

function commandsChanged() {
  out({
    type: 'system',
    subtype: 'commands_changed',
    commands: [
      { name: 'fake-skill', description: 'Skill falsa do e2e' },
      { name: 'review', description: 'Revisa um PR', argumentHint: '<pr>' },
      { name: 'doctor', description: 'Só no terminal' },
    ],
  });
}

function replay(name) {
  const lines = readFileSync(join(here, '..', 'fixtures', 'claude', `${name}.ndjson`), 'utf8').trim().split('\n');
  for (const l of lines) {
    const o = JSON.parse(l);
    if (o.type === 'system' && o.subtype === 'init') {
      initDone = true;
      o.session_id = sessionId;
      Object.assign(o, SLASH);
      out(o);
      commandsChanged();
      continue;
    } else if (o.session_id) o.session_id = sessionId;
    out(o);
  }
}

function result(extra = {}) {
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: sessionId,
    usage: { input_tokens: 1, output_tokens: 1 },
    ...extra,
  });
}

function textBlocks(text) {
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  for (const w of text.split(' ')) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${w} ` } } });
  }
  out({ type: 'assistant', message: { id: 'msg_' + randomUUID(), role: 'assistant', content: [{ type: 'text', text }] } });
}

/** Calls one tool of the real quadro MCP server (from --mcp-config) and returns its text. */
async function callQuadro(name, args) {
  const cfgPath = argOf('--mcp-config');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')).mcpServers.quadro;
  const expand = (v) => v.replace(/\$\{(\w+)\}/g, (_, n) => process.env[n] ?? '');
  const env = { ...process.env };
  for (const [k, v] of Object.entries(cfg.env ?? {})) env[k] = expand(v);
  const transport = new StdioClientTransport({ command: cfg.command, args: cfg.args, env, stderr: 'ignore' });
  const client = new Client({ name: 'fake-claude', version: '0' });
  await client.connect(transport);
  try {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    return r.content.map((c) => c.text ?? '').join('\n');
  } finally {
    await client.close();
  }
}

async function callPermission(input) {
  const cfgPath = argOf('--mcp-config');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')).mcpServers.quadro;
  const expand = (v) => v.replace(/\$\{(\w+)\}/g, (_, n) => process.env[n] ?? '');
  const env = { ...process.env };
  for (const [k, v] of Object.entries(cfg.env ?? {})) env[k] = expand(v);
  const transport = new StdioClientTransport({ command: cfg.command, args: cfg.args, env, stderr: 'ignore' });
  const client = new Client({ name: 'fake-claude', version: '0' });
  await client.connect(transport);
  try {
    const r = await client.callTool(
      { name: 'permission_prompt', arguments: { tool_name: 'Bash', input, tool_use_id: 'toolu_fake1' } },
      undefined,
      { timeout: 120_000 },
    );
    return JSON.parse(r.content[0].text);
  } finally {
    await client.close();
  }
}

async function turn(msg) {
  interrupted = false;
  const text = JSON.stringify(msg?.message?.content ?? '');
  const mode = /\[fake:(\w+)\]/.exec(text)?.[1] ?? defaultMode;
  if (mode === 'simple') {
    replay('simple');
  } else if (mode === 'error') {
    replay('error');
  } else if (mode === 'tool') {
    init('connected');
    const input = { command: 'echo hi' };
    const decision = await callPermission(input);
    out({
      type: 'assistant',
      message: { id: 'msg_t', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fake1', name: 'Bash', input }] },
    });
    const ok = decision.behavior === 'allow';
    out({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_fake1', content: ok ? 'hi' : decision.message, is_error: !ok }],
      },
    });
    const final = ok ? 'Done, it ran.' : 'The command was denied.';
    textBlocks(final);
    result({ result: final });
  } else if (mode === 'quota' || mode === 'quotaerr') {
    // quota: the 5 h window is at 95% and the turn completes; quotaerr: the window is full and the turn fails.
    init();
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const utilization = mode === 'quota' ? 0.95 : 1;
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization, resetsAt } });
    if (mode === 'quota') {
      textBlocks('Working near the limit.');
      result({ result: 'Working near the limit.' });
    } else {
      out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit · resets 3pm", session_id: sessionId, usage: {} });
    }
  } else if (mode === 'denied') {
    init();
    const input = { file_path: 'tests/billing.test.ts', old_string: 'a', new_string: 'b' };
    out({ type: 'assistant', message: { id: 'msg_d', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_denied1', name: 'Edit', input }] } });
    out({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_denied1', content: '<tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>', is_error: true }],
      },
    });
    textBlocks('The edit was refused.');
    result({ result: 'The edit was refused.' });
  } else if (mode === 'bash') {
    init();
    out({ type: 'assistant', message: { id: 'msg_b', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bash1', name: 'Bash', input: { command: 'npm test' } }] } });
    out({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash1', content: 'Exit code 3\nFAIL one test', is_error: true }] },
    });
    textBlocks('The tests failed.');
    result({ result: 'The tests failed.' });
  } else if (mode === 'handoff') {
    // Ends with the structured handoff the Quadro asks of every worker (0.10, G3).
    init();
    const final = ['Login corrigido.', '', '## Handoff', 'Status: partial', 'Delivered: src/login.ts', 'Decisions:', '- manter a API antiga', 'Questions:', '- posso apagar o arquivo velho?'].join('\n');
    textBlocks(final);
    result({ result: final });
  } else if (mode === 'edit') {
    init();
    writeFileSync(join(process.cwd(), 'base.txt'), 'changed by the fake agent\n');
    writeFileSync(join(process.cwd(), 'fake-new.txt'), 'new from the fake agent\n');
    textBlocks('Edited files.');
    result({ result: 'Edited files.' });
  } else if (mode === 'args') {
    // Reports the context profile the Quadro started it with (lean = without the user's MCPs and skills).
    init();
    const lean = argv.includes('--strict-mcp-config') && argv.includes('--disable-slash-commands');
    const final = `Contexto do fake: ${lean ? 'enxuto' : 'completo'}`;
    textBlocks(final);
    result({ result: final });
  } else if (mode === 'connector') {
    // Calls the `fake` connector's write_thing through the quadro gateway (0.11): it asks for approval first.
    init('connected');
    const text = await callQuadro('call_connector', { name: 'fake', tool: 'write_thing', args: { what: 'e2e' } });
    const final = text.includes('wrote e2e') ? 'Conector respondeu: wrote e2e' : `Conector falhou: ${text.slice(0, 200)}`;
    textBlocks(final);
    result({ result: final });
  } else if (mode === 'context') {
    // Context meter (0.9): 150 000 of a 200 000-token window = 75% (above the 70% hint).
    init();
    const usage = { input_tokens: 1000, cache_read_input_tokens: 140_000, cache_creation_input_tokens: 9000, output_tokens: 10 };
    out({ type: 'assistant', message: { id: 'msg_c', role: 'assistant', content: [{ type: 'text', text: 'Contexto cheio.' }], usage } });
    result({
      result: 'Contexto cheio.',
      modelUsage: { 'fake-model': { inputTokens: 1000, cacheReadInputTokens: 140_000, cacheCreationInputTokens: 9000, contextWindow: 200_000 } },
    });
  } else if (mode === 'slow') {
    init();
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    for (let i = 0; i < 300 && !interrupted; i++) {
      out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${i} ` } } });
      await sleep(100);
    }
    if (interrupted) {
      out({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        terminal_reason: 'aborted_streaming',
        session_id: sessionId,
        usage: {},
      });
    } else result({ result: 'finished' });
  }
}

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length > 0) {
    const msg = queue.shift();
    try {
      await turn(msg);
    } catch (e) {
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: String(e), session_id: sessionId, usage: {} });
    }
  }
  busy = false;
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const o = JSON.parse(line);
    if (o.type === 'user') {
      queue.push(o);
      void pump();
    } else if (o.type === 'control_request' && o.request?.subtype === 'interrupt') {
      interrupted = true;
      out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { still_queued: [] } } });
    }
  }
});
process.stdin.on('end', async () => {
  while (busy) await sleep(50);
  process.exit(0);
});
