// Fake `codex app-server` for tests: JSON-RPC 2.0 over NDJSON on stdin/stdout.
// FAKE_MODE: simple (default) | approval | edit | slow
//  - simple    turn with streamed deltas, a final message and token usage
//  - approval  asks item/commandExecution/requestApproval; runs or declines the command by the answer
//  - edit      asks item/fileChange/requestApproval (skipped by the client in acceptEdits mode)
//  - slow      streams deltas until turn/interrupt
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_MODE ?? 'simple';
const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
const notify = (method, params) => send({ method, params });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waiters = new Map();
let nextServerId = 100;
function askClient(method, params) {
  const id = nextServerId++;
  send({ id, method, params });
  return new Promise((resolve) => waiters.set(id, resolve));
}

const thread = { id: null };
let turnSeq = 0;
let interrupted = false;
let activeTurn = null;

const turnObj = (id, status) => ({ id, rootTurnId: id, items: [], status, error: null });
const agentItem = (id, text) => ({ type: 'agentMessage', id, text, phase: 'final_answer' });

async function runTurn(turnId) {
  activeTurn = turnId;
  interrupted = false;
  const threadId = thread.id;
  notify('turn/started', { threadId, turn: turnObj(turnId, 'inProgress') });

  if (mode === 'slow') {
    const msgId = `msg_${turnId}`;
    for (let i = 0; i < 300 && !interrupted; i++) {
      notify('item/agentMessage/delta', { threadId, turnId, itemId: msgId, delta: `${i} ` });
      await sleep(40);
    }
    notify('turn/completed', { threadId, turn: turnObj(turnId, interrupted ? 'interrupted' : 'completed') });
    activeTurn = null;
    return;
  }

  if (mode === 'approval') {
    const itemId = `exec_${turnId}`;
    const answer = await askClient('item/commandExecution/requestApproval', {
      kind: 'command',
      threadId,
      turnId,
      itemId,
      startedAtMs: Date.now(),
      environmentId: 'local',
      reason: 'Allow the fake shell to run echo hi?',
      command: 'echo hi',
      cwd: process.cwd(),
    });
    const accepted = answer?.result?.decision === 'accept';
    const cmd = { type: 'commandExecution', id: itemId, command: 'echo hi', cwd: process.cwd() };
    notify('item/started', { threadId, turnId, item: { ...cmd, status: 'inProgress', exitCode: null, aggregatedOutput: null } });
    notify('item/completed', {
      threadId,
      turnId,
      item: accepted
        ? { ...cmd, status: 'completed', exitCode: 0, aggregatedOutput: 'hi\n' }
        : { ...cmd, status: 'declined', exitCode: null, aggregatedOutput: null },
    });
    const text = accepted ? 'command ran' : 'command denied';
    notify('item/completed', { threadId, turnId, item: agentItem(`msg_${turnId}`, text) });
    notify('turn/completed', { threadId, turn: turnObj(turnId, 'completed') });
    activeTurn = null;
    return;
  }

  if (mode === 'edit') {
    const itemId = `patch_${turnId}`;
    const answer = await askClient('item/fileChange/requestApproval', { threadId, turnId, itemId, startedAtMs: Date.now(), reason: 'write a.txt' });
    const accepted = answer?.result?.decision === 'accept';
    const patch = { type: 'fileChange', id: itemId, changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: '+x' }] };
    notify('item/started', { threadId, turnId, item: { ...patch, status: 'inProgress' } });
    notify('item/completed', { threadId, turnId, item: { ...patch, status: accepted ? 'completed' : 'declined' } });
    notify('item/completed', { threadId, turnId, item: agentItem(`msg_${turnId}`, accepted ? 'edited' : 'edit denied') });
    notify('turn/completed', { threadId, turn: turnObj(turnId, 'completed') });
    activeTurn = null;
    return;
  }

  const msgId = `msg_${turnId}`;
  notify('item/started', { threadId, turnId, item: agentItem(msgId, '') });
  notify('item/agentMessage/delta', { threadId, turnId, itemId: msgId, delta: 'Oi ' });
  await sleep(20);
  notify('item/agentMessage/delta', { threadId, turnId, itemId: msgId, delta: 'do Codex' });
  notify('item/completed', { threadId, turnId, item: agentItem(msgId, 'Oi do Codex') });
  notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: { totalTokens: 7 } } });
  notify('turn/completed', { threadId, turn: turnObj(turnId, 'completed') });
  activeTurn = null;
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === undefined) {
    // response to a server request
    waiters.get(m.id)?.(m);
    waiters.delete(m.id);
    return;
  }
  switch (m.method) {
    case 'initialize':
      send({ id: m.id, result: { userAgent: 'fake-codex/0.0.0', codexHome: 'x', platformFamily: 'windows', platformOs: 'windows' } });
      break;
    case 'initialized':
      break;
    case 'thread/start':
      thread.id = `thr_${randomUUID()}`;
      send({ id: m.id, result: { thread: { id: thread.id }, model: m.params.model ?? 'fake-model' } });
      break;
    case 'thread/resume':
      if (!String(m.params.threadId).startsWith('thr_')) {
        send({ id: m.id, error: { code: -32600, message: `no rollout found for thread id ${m.params.threadId}` } });
        break;
      }
      thread.id = m.params.threadId;
      send({ id: m.id, result: { thread: { id: thread.id }, model: m.params.model ?? 'fake-model' } });
      break;
    case 'model/list':
      send({ id: m.id, result: { data: [{ model: 'fake-a', hidden: false }, { model: 'fake-hidden', hidden: true }, { model: 'fake-b', hidden: false }], nextCursor: null } });
      break;
    case 'turn/start': {
      const turnId = `turn_${++turnSeq}`;
      send({ id: m.id, result: { turn: turnObj(turnId, 'inProgress') } });
      void runTurn(turnId);
      break;
    }
    case 'turn/interrupt':
      interrupted = true;
      send({ id: m.id, result: {} });
      break;
    default:
      send({ id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } });
  }
});
rl.on('close', () => process.exit(0));
