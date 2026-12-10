import { describe, expect, it } from 'vitest';
import type { AgentEvent, Pane } from '../../shared/types.js';
import { nullLogger } from '../log.js';
import { TurnFlags } from '../rules/flagTurn.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { CommandLog } from './commandLog.js';
import { Receipts } from './receipts.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

function setup() {
  const store = createStore(openDb(':memory:'));
  const project = store.projects.open('C:/tmp/quadro-receipts-test2');
  const mk = (role: 'master' | 'worker', owner?: string) =>
    store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, ...(owner && { ownerPaneId: owner }), config: { agent: 'claude', role, permissionMode: 'ask' } }) as AgentPane;
  const lead = mk('master');
  const worker = mk('worker', lead.id);
  let clock = 1000;
  const commands = new CommandLog({ store, testCommandsFor: () => ['npm test'], now: () => clock });
  const flags = new TurnFlags();
  const injected: { paneId: string; e: AgentEvent }[] = [];
  const receipts = new Receipts({ store, agents: { inject: (paneId, e) => void injected.push({ paneId, e }) }, log: nullLogger, commands, flags, now: () => clock });
  const feed = (paneId: string, e: AgentEvent): void => {
    commands.ingest(paneId, e);
    receipts.ingest(paneId, e);
  };
  const run = (paneId: string, id: string, command: string, o: { ok?: boolean; exitCode?: number } = {}): void => {
    feed(paneId, { type: 'tool.start', itemId: id, name: 'Bash', input: { command } });
    clock += 5;
    feed(paneId, { type: 'tool.end', itemId: id, ok: o.ok ?? true, ...(o.exitCode !== undefined && { exitCode: o.exitCode }) });
  };
  const flush = (): Promise<void> => new Promise((ok) => setImmediate(ok));
  return { store, lead, worker, commands, flags, injected, feed, run, flush, tick: (ms: number) => (clock += ms), now: () => clock };
}

describe('Receipts', () => {
  it('writes a receipt after the lead turn ends, with the team commands', async () => {
    const s = setup();
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.tick(5);
    s.run(s.worker.id, 'w1', 'npm test', { ok: false, exitCode: 1 });
    s.run(s.lead.id, 'l1', 'git diff');
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: 'done' });
    expect(s.injected).toEqual([]); // not before the next tick: the turn.end is never delayed
    await s.flush();
    expect(s.injected).toHaveLength(1);
    const first = s.injected[0];
    expect(first?.paneId).toBe(s.lead.id);
    expect(first?.e).toMatchObject({ type: 'receipt', failed: 1, more: 0 });
    expect(first?.e.type === 'receipt' && first.e.commands.map((c) => [c.command, c.test])).toEqual([['npm test', true], ['git diff', false]]);
    expect(first?.e.type === 'receipt' && first.e.suspicious).toBeUndefined();
  });

  it('a turn with no command and no flag leaves no receipt', async () => {
    const s = setup();
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: 'hi' });
    await s.flush();
    expect(s.injected).toEqual([]);
  });

  it('the turn of a worker never gets a receipt', async () => {
    const s = setup();
    s.feed(s.worker.id, { type: 'status', status: 'working' });
    s.run(s.worker.id, 'w1', 'npm test');
    s.feed(s.worker.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    await s.flush();
    expect(s.injected).toEqual([]);
  });

  it('commands of the previous lead turn do not come back in the next receipt', async () => {
    const s = setup();
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.run(s.lead.id, 'a', 'npm test');
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    await s.flush();
    s.tick(50);
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.tick(5);
    s.run(s.lead.id, 'b', 'git status');
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    await s.flush();
    const last = s.injected.at(-1)?.e;
    expect(last?.type === 'receipt' && last.commands.map((c) => c.itemId)).toEqual(['b']);
  });

  it('marks a green run as suspicious when a worker edited a protected path in the window', async () => {
    const s = setup();
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.tick(5);
    s.run(s.worker.id, 'w1', 'npm test', { exitCode: 0 });
    s.tick(5);
    s.flags.add(s.worker.id, { ts: s.now(), rule: 'testes', paths: ['tests/a.test.ts'] });
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    await s.flush();
    const e = s.injected[0]?.e;
    expect(e?.type === 'receipt' && e.suspicious).toEqual([{ rule: 'testes', paths: ['tests/a.test.ts'], paneNumber: s.worker.number }]);
  });

  it('a flag alone, with no command, still produces a receipt; an old flag does not count', async () => {
    const s = setup();
    s.flags.add(s.worker.id, { ts: 1, rule: 'ci', paths: ['.github/workflows/a.yml'] }); // before the turn
    s.tick(50);
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.tick(5);
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    await s.flush();
    expect(s.injected).toEqual([]);
    s.tick(50);
    s.feed(s.lead.id, { type: 'status', status: 'working' });
    s.tick(5);
    s.flags.add(s.worker.id, { ts: s.now(), rule: 'ci', paths: ['.github/workflows/a.yml'] });
    s.feed(s.lead.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    await s.flush();
    expect(s.injected[0]?.e).toMatchObject({ type: 'receipt', commands: [], suspicious: [{ rule: 'ci' }] });
  });
});
