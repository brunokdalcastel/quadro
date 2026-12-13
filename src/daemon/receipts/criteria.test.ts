import { describe, expect, it } from 'vitest';
import type { Criterion } from '../../shared/teamCharter.js';
import type { ReceiptCommand, Pane } from '../../shared/types.js';
import { criteriaDone, criteriaLine } from '../../shared/criteria.js';
import { nullLogger } from '../log.js';
import { TurnFlags } from '../rules/flagTurn.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { charterKey } from '../orchestration/charters.js';
import { readCharter } from '../orchestration/charters.js';
import { CommandLog } from './commandLog.js';
import { criteriaState } from './criteria.js';
import { Receipts } from './receipts.js';
import { TeamDone } from './teamDone.js';

const cmd = (command: string, ok: boolean, exitCode?: number, paneNumber = 2): ReceiptCommand => ({
  paneId: 'p',
  paneNumber,
  itemId: command,
  command,
  ok,
  ...(exitCode !== undefined && { exitCode }),
  durationMs: 1,
  tail: '',
  test: true,
});
const criteria: Criterion[] = [
  { kind: 'command', command: 'npm test', expect: 'exit0' },
  { kind: 'command', command: 'npm run build', expect: 'exit0' },
  { kind: 'check', text: 'tela revisada' },
];

describe('criteriaState', () => {
  it('the last matching command decides; checks follow the marks', () => {
    const items = criteriaState(criteria, [cmd('npm test -- a', false, 1), cmd('npm test', true, 0, 3)], false, new Set());
    expect(items).toEqual([
      { kind: 'command', text: 'npm test', state: 'provado', paneNumber: 3, exitCode: 0 },
      { kind: 'command', text: 'npm run build', state: 'não rodou' },
      { kind: 'check', text: 'tela revisada', state: 'conferir' },
    ]);
    expect(criteriaLine(items)).toBe('Critérios: 1 de 3 provados');
    expect(criteriaDone(items)).toBe(false);
  });
  it('a later failure wins; a protected edit makes the green suspicious and not done', () => {
    expect(criteriaState(criteria.slice(0, 1), [cmd('npm test', true, 0), cmd('npm test', false, 2)], false, new Set())[0]?.state).toBe('falhou');
    const sus = criteriaState(criteria.slice(0, 1), [cmd('npm test', true, 0)], true, new Set());
    expect(sus[0]?.state).toBe('provado, mas suspeito');
    expect(criteriaDone(sus)).toBe(false);
  });
  it('a prefix that is not a whole word does not match', () => {
    expect(criteriaState(criteria.slice(0, 1), [cmd('npm testx', true, 0)], false, new Set())[0]?.state).toBe('não rodou');
  });
  it('all proved and checked is done', () => {
    const items = criteriaState(criteria, [cmd('npm test', true, 0), cmd('npm run build', true, 0)], false, new Set(['tela revisada']));
    expect(criteriaDone(items)).toBe(true);
  });
});

type AgentPane = Extract<Pane, { kind: 'agent' }>;

describe('receipt with criteria and TeamDone', () => {
  it('writes a receipt with criteria even without commands, and the team becomes done once checked', async () => {
    const store = createStore(openDb(':memory:'));
    const project = store.projects.open('C:/tmp/quadro-criteria-test');
    const lead = store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'master', permissionMode: 'ask' } }) as AgentPane;
    store.settings.set(charterKey(lead.id), { version: 1, goal: 'x', done: [{ kind: 'check', text: 'tela revisada' }] });
    const topics: string[] = [];
    const done = new TeamDone({ store, router: { broadcast: (t: string) => void topics.push(t) } as never });
    const injected: unknown[] = [];
    let clock = 1000;
    const commands = new CommandLog({ store, testCommandsFor: () => [], now: () => clock });
    const receipts = new Receipts({ store, agents: { inject: (_id, e) => void injected.push(e) }, log: nullLogger, commands, flags: new TurnFlags(), charterOf: (id) => readCharter(store, id), done, now: () => clock });
    commands.ingest(lead.id, { type: 'status', status: 'working' });
    clock += 10;
    expect(receipts.criteriaNow(lead.id)).toEqual([{ kind: 'check', text: 'tela revisada', state: 'conferir' }]);
    expect(receipts.write(lead.id, 1000, clock)).toBe(true);
    expect(injected[0]).toMatchObject({ type: 'receipt', commands: [], criteria: [{ state: 'conferir' }] });
    expect(done.info(lead.id, readCharter(store, lead.id))?.ready).toBe(false);
    done.setChecked(lead.id, 'tela revisada', true);
    expect(done.info(lead.id, readCharter(store, lead.id))).toMatchObject({ ready: true, line: 'Critérios: 1 de 1 provado' });
    expect(store.events.list(project.id, { kinds: ['criterion.checked'] })).toHaveLength(1);
    expect(topics).toContain('team.done');
    done.forget(lead.id);
    expect(done.checked(lead.id).size).toBe(0);
  });
});
