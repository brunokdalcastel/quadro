import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../shared/types.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { AbsenceWatch, alarmMessage, dueAlarms, newAbsenceState } from './absence.js';

const CFG = { workerSilentMin: 10, approvalWaitMin: 15 };
const MIN = 60_000;

describe('dueAlarms', () => {
  it('raises worker.silent only for a working worker silent long enough', () => {
    const s = newAbsenceState(true, 0);
    s.status = 'working';
    expect(dueAlarms(s, 9 * MIN, CFG)).toEqual([]);
    expect(dueAlarms(s, 10 * MIN, CFG)).toEqual([{ kind: 'silent', key: 'silent:0', minutes: 10 }]);
    s.status = 'idle';
    expect(dueAlarms(s, 60 * MIN, CFG)).toEqual([]);
  });

  it('ignores silence of a lead (not a worker)', () => {
    const s = newAbsenceState(false, 0);
    s.status = 'working';
    expect(dueAlarms(s, 60 * MIN, CFG)).toEqual([]);
  });

  it('raises approval.waiting for any pane and skips fired keys', () => {
    const s = newAbsenceState(false, 0);
    s.approvalsSince.set('a1', 0);
    expect(dueAlarms(s, 14 * MIN, CFG)).toEqual([]);
    const [a] = dueAlarms(s, 15 * MIN, CFG);
    expect(a).toEqual({ kind: 'approval', key: 'approval:a1', minutes: 15 });
    s.fired.add(a!.key);
    expect(dueAlarms(s, 30 * MIN, CFG)).toEqual([]);
  });
});

describe('alarmMessage', () => {
  it('speaks Portuguese', () => {
    expect(alarmMessage({ number: 7 }, 'worker', { kind: 'silent', key: 'k', minutes: 10 })).toBe('Worker 7 está há 10 min sem saída.');
    expect(alarmMessage({ number: 3 }, 'other', { kind: 'approval', key: 'k', minutes: 15 })).toBe('#3 espera sua aprovação há 15 min.');
  });
});

function setup() {
  const store = createStore(openDb(':memory:'));
  const project = store.projects.open('C:/tmp/quadro-absence-test');
  const mk = (role: 'master' | 'worker', owner?: string) =>
    store.panes.create({ projectId: project.id, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, ...(owner && { ownerPaneId: owner }), config: { agent: 'claude', role, permissionMode: 'ask' } } as never);
  const lead = mk('master');
  const worker = mk('worker', lead.id);
  let clock = 0;
  const sent: { topic: string; data: { message: string } }[] = [];
  const watch = new AbsenceWatch({
    store,
    router: { broadcast: ((topic: string, data: { message: string }) => void sent.push({ topic, data })) as never },
    log: { info() {}, warn() {}, error() {}, debug() {} } as never,
    cfgFor: () => CFG,
    now: () => clock,
  });
  const ev = (id: string, e: AgentEvent) => watch.ingest(id, e);
  return { store, lead, worker, watch, sent, ev, at: (t: number) => (clock = t * MIN) };
}

describe('AbsenceWatch', () => {
  it('fires once, rearms after a new event', () => {
    const t = setup();
    t.at(0);
    t.ev(t.worker.id, { type: 'status', status: 'working' } as AgentEvent);
    t.at(10);
    t.watch.check();
    t.at(12);
    t.watch.check();
    expect(t.sent.map((s) => s.data.message)).toEqual([`Worker ${t.worker.number} está há 10 min sem saída.`]);
    t.ev(t.worker.id, { type: 'status', status: 'working' } as AgentEvent);
    t.at(22);
    t.watch.check();
    expect(t.sent).toHaveLength(2);
  });

  it('does not fire for a resolved approval', () => {
    const t = setup();
    t.at(0);
    t.ev(t.lead.id, { type: 'approval.request', approvalId: 'a1', title: 't', detail: '' } as AgentEvent);
    t.at(5);
    t.ev(t.lead.id, { type: 'approval.resolved', approvalId: 'a1', decision: 'allow' } as AgentEvent);
    t.at(30);
    t.watch.check();
    expect(t.sent).toHaveLength(0);
  });

  it('fires for an approval left pending and forgets a closed pane', () => {
    const t = setup();
    t.at(0);
    t.ev(t.lead.id, { type: 'approval.request', approvalId: 'a1', title: 't', detail: '' } as AgentEvent);
    t.at(15);
    t.watch.check();
    expect(t.sent).toHaveLength(1);
    t.watch.forget(t.lead.id);
    t.at(60);
    t.watch.check();
    expect(t.sent).toHaveLength(1);
  });
});
