import { describe, expect, it } from 'vitest';
import type { AgentEvent, Pane } from '../../shared/types.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { CommandLog, isCommandTool, isTestCommand, tailOf } from './commandLog.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;

function setup(tests: string[] = ['npm test']) {
  const store = createStore(openDb(':memory:'));
  const project = store.projects.open('C:/tmp/quadro-receipts-test');
  const mk = (role: 'master' | 'worker', owner?: string) =>
    store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, ...(owner && { ownerPaneId: owner }), config: { agent: 'claude', role, permissionMode: 'ask' } }) as AgentPane;
  const lead = mk('master');
  const worker = mk('worker', lead.id);
  const otherLead = mk('master');
  const otherWorker = mk('worker', otherLead.id);
  let clock = 1000;
  const log = new CommandLog({ store, testCommandsFor: () => tests, now: () => clock });
  const run = (paneId: string, itemId: string, command: string, o: { ok?: boolean; exitCode?: number; output?: string; ms?: number; seq?: number; name?: string } = {}): void => {
    log.ingest(paneId, { type: 'tool.start', itemId, name: o.name ?? 'Bash', input: { command } }, o.seq);
    clock += o.ms ?? 10;
    log.ingest(paneId, { type: 'tool.end', itemId, ok: o.ok ?? true, ...(o.output !== undefined && { output: o.output }), ...(o.exitCode !== undefined && { exitCode: o.exitCode }) } as AgentEvent);
  };
  return { log, lead, worker, otherLead, otherWorker, run, tick: (ms: number) => (clock += ms), now: () => clock, working: (id: string) => log.ingest(id, { type: 'status', status: 'working' }) };
}

describe('isCommandTool', () => {
  it('reads the shell tools of the three CLIs', () => {
    expect(isCommandTool('Bash', { command: 'npm test' })).toBe('npm test');
    expect(isCommandTool('shell', { command: 'ls', cwd: 'C:\\p' })).toBe('ls');
    expect(isCommandTool('execute', { command: 'dir' })).toBe('dir');
  });
  it('ignores everything else', () => {
    expect(isCommandTool('Read', { command: 'x' })).toBeUndefined();
    expect(isCommandTool('Bash', {})).toBeUndefined();
    expect(isCommandTool('Bash', { command: '  ' })).toBeUndefined();
    expect(isCommandTool('Bash', 'npm test')).toBeUndefined();
  });
});

describe('tailOf and isTestCommand', () => {
  it('keeps the last 20 lines and at most 2 KB', () => {
    const out = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
    expect(tailOf(out).split('\n')).toHaveLength(20);
    expect(tailOf(out).endsWith('l29')).toBe(true);
    expect(Buffer.byteLength(tailOf('x'.repeat(10_000)))).toBeLessThanOrEqual(2048);
    expect(tailOf(undefined)).toBe('');
  });
  it('matches a test command by prefix, not by substring', () => {
    expect(isTestCommand('npm test', ['npm test'])).toBe(true);
    expect(isTestCommand('npm test -- --run', ['npm test'])).toBe(true);
    expect(isTestCommand('npm  test', ['npm test'])).toBe(true);
    expect(isTestCommand('npm testing', ['npm test'])).toBe(false);
    expect(isTestCommand('echo npm test', ['npm test'])).toBe(false);
    expect(isTestCommand('npm test', [])).toBe(false);
  });
});

describe('CommandLog', () => {
  it('closes a command with duration, ok, exit code, tail and the row of its start', () => {
    const s = setup();
    s.working(s.lead.id);
    s.run(s.lead.id, 'a', 'npm test', { ok: false, exitCode: 1, output: 'FAIL\nboom', ms: 250, seq: 7 });
    const { commands, more } = s.log.teamWindow(s.lead.id, 0, s.now());
    expect(more).toBe(0);
    expect(commands).toEqual([
      { paneId: s.lead.id, paneNumber: s.lead.number, itemId: 'a', seq: 7, command: 'npm test', ok: false, exitCode: 1, durationMs: 250, tail: 'FAIL\nboom', test: true },
    ]);
  });

  it('the team window has the lead and its workers, not another team, and only commands that started inside it', () => {
    const s = setup();
    s.run(s.lead.id, 'old', 'git status');
    s.tick(100);
    const from = s.now();
    s.run(s.worker.id, 'w1', 'npm run build');
    s.run(s.otherWorker.id, 'x1', 'rm -rf nothing');
    s.run(s.lead.id, 'l1', 'git diff');
    const to = s.now();
    s.tick(100);
    s.run(s.lead.id, 'late', 'git log');
    const { commands } = s.log.teamWindow(s.lead.id, from, to);
    expect(commands.map((c) => c.itemId)).toEqual(['w1', 'l1']);
    expect(commands.map((c) => c.paneNumber)).toEqual([s.worker.number, s.lead.number]);
  });

  it('keeps at most 50 commands and counts the rest', () => {
    const s = setup();
    for (let i = 0; i < 60; i++) s.run(s.worker.id, `c${i}`, `echo ${i}`);
    const { commands, more } = s.log.teamWindow(s.lead.id, 0, s.now());
    expect(commands).toHaveLength(50);
    expect(commands[0]?.itemId).toBe('c0');
    expect(more).toBe(10);
  });

  it('keeps the receipt under 32 KB', () => {
    const s = setup();
    for (let i = 0; i < 30; i++) s.run(s.worker.id, `c${i}`, 'echo', { output: 'y'.repeat(2000) });
    const { commands, more } = s.log.teamWindow(s.lead.id, 0, s.now());
    const bytes = commands.reduce((n, c) => n + c.command.length + c.tail.length, 0);
    expect(bytes).toBeLessThanOrEqual(32 * 1024);
    expect(commands.length + more).toBe(30);
    expect(more).toBeGreaterThan(0);
  });

  it('marks test runs by the project test commands', () => {
    const s = setup(['npm test']);
    s.run(s.worker.id, 'a', 'npm test -- --run');
    s.run(s.worker.id, 'b', 'npm run lint');
    expect(s.log.teamWindow(s.lead.id, 0, s.now()).commands.map((c) => c.test)).toEqual([true, false]);
  });

  it('ignores tools that are not shells and calls that never ended', () => {
    const s = setup();
    s.run(s.worker.id, 'r', 'x', { name: 'Read' });
    s.log.ingest(s.worker.id, { type: 'tool.start', itemId: 'open', name: 'Bash', input: { command: 'sleep 9' } });
    expect(s.log.teamWindow(s.lead.id, 0, s.now()).commands).toEqual([]);
  });

  it('lastTurn is the pane current or last turn, not the one before', () => {
    const s = setup();
    s.working(s.worker.id);
    s.tick(10);
    s.run(s.worker.id, 'a', 'npm test');
    s.log.ingest(s.worker.id, { type: 'turn.end', reason: 'completed', lastText: '' });
    s.tick(10);
    s.working(s.worker.id);
    s.tick(10);
    s.run(s.worker.id, 'b', 'npm run build');
    expect(s.log.lastTurn(s.worker.id).map((c) => c.itemId)).toEqual(['b']);
    expect(s.log.lastTurn(s.lead.id)).toEqual([]);
  });

  it('lastTurn is limited to 20 commands', () => {
    const s = setup();
    s.working(s.worker.id);
    for (let i = 0; i < 25; i++) s.run(s.worker.id, `c${i}`, `echo ${i}`);
    expect(s.log.lastTurn(s.worker.id)).toHaveLength(20);
  });

  it('forget drops everything about a pane', () => {
    const s = setup();
    s.working(s.worker.id);
    s.run(s.worker.id, 'a', 'ls');
    s.log.forget(s.worker.id);
    expect(s.log.lastTurn(s.worker.id)).toEqual([]);
    expect(s.log.turnStart(s.worker.id)).toBeUndefined();
  });
});
