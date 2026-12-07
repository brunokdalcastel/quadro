import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../shared/types.js';
import type { Logger } from '../log.js';
import { openDb } from './db.js';
import { createStore } from './index.js';
import { eventOf, ProjectEventRecorder, recordEvent, teamIdOf } from './projectEvents.js';

const rect = { x: 0, y: 0, w: 100, h: 80 };
const log = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;

function setup() {
  const store = createStore(openDb(':memory:'));
  const p = store.projects.open('C:\\proj');
  const lead = store.panes.create({ projectId: p.id, kind: 'agent', title: 'Lead', rect, config: { agent: 'claude', role: 'master', permissionMode: 'auto' } });
  const worker = store.panes.create({ projectId: p.id, kind: 'agent', title: 'W', rect, ownerPaneId: lead.id, config: { agent: 'codex', role: 'worker', permissionMode: 'auto' } });
  const solo = store.panes.create({ projectId: p.id, kind: 'agent', title: 'S', rect, config: { agent: 'claude', role: 'solo', permissionMode: 'auto' } });
  return { store, p, lead, worker, solo };
}

describe('teamIdOf / recordEvent', () => {
  it('a lead is its own team, a worker belongs to its lead, a solo agent to none', () => {
    const { store, lead, worker, solo } = setup();
    expect(teamIdOf(store, lead)).toBe(lead.id);
    expect(teamIdOf(store, worker)).toBe(lead.id);
    expect(teamIdOf(store, solo)).toBeUndefined();
  });

  it('copies number, title and team', () => {
    const { store, p, worker, lead } = setup();
    const e = recordEvent(store, worker, 'pane.closed', { paneKind: 'agent' }, 42);
    expect(e).toMatchObject({ projectId: p.id, ts: 42, kind: 'pane.closed', paneId: worker.id, paneNumber: worker.number, paneTitle: 'W', teamId: lead.id });
  });
});

describe('eventOf', () => {
  it('maps agent events', () => {
    expect(eventOf({ type: 'status', status: 'working' }, false)?.kind).toBe('turn.started');
    expect(eventOf({ type: 'status', status: 'working' }, true)).toBeUndefined();
    expect(eventOf({ type: 'status', status: 'idle' }, true)).toBeUndefined();
    expect(eventOf({ type: 'turn.end', reason: 'completed', lastText: 'ok' }, true)).toEqual({ kind: 'turn.completed', data: { text: 'ok' } });
    expect(eventOf({ type: 'turn.end', reason: 'error', lastText: '' }, true)).toEqual({ kind: 'turn.completed', data: { reason: 'error' } });
    expect(eventOf({ type: 'turn.end', reason: 'interrupted', lastText: 'x' }, true)?.kind).toBe('turn.interrupted');
    expect(eventOf({ type: 'approval.request', approvalId: 'a', title: 'Allow Bash?', detail: '' }, true)).toEqual({
      kind: 'approval.requested',
      data: { approvalId: 'a', title: 'Allow Bash?' },
    });
    expect(eventOf({ type: 'approval.resolved', approvalId: 'a', decision: 'deny' }, true)?.data).toEqual({ approvalId: 'a', decision: 'deny' });
    expect(eventOf({ type: 'error', message: 'limit', reason: 'quota', resetsAt: 9 }, true)).toEqual({ kind: 'quota', data: { text: 'limit', resetsAt: 9 } });
    expect(eventOf({ type: 'error', message: 'x'.repeat(400) }, true)?.data['text']).toHaveLength(301);
    expect(eventOf({ type: 'text.delta', itemId: 'i', delta: 'x' }, true)).toBeUndefined();
  });
});

describe('ProjectEventRecorder', () => {
  it('records one turn.started per turn, even across an approval', () => {
    const { store, p, solo } = setup();
    const r = new ProjectEventRecorder({ store, log });
    const seq: AgentEvent[] = [
      { type: 'status', status: 'working' },
      { type: 'approval.request', approvalId: 'a', title: 't', detail: '' },
      { type: 'status', status: 'awaiting_approval' },
      { type: 'approval.resolved', approvalId: 'a', decision: 'allow' },
      { type: 'status', status: 'working' },
      { type: 'turn.end', reason: 'completed', lastText: 'feito' },
      { type: 'status', status: 'idle' },
      { type: 'status', status: 'working' },
    ];
    for (const e of seq) r.onAgentEvent(solo.id, e);
    expect(store.events.list(p.id).map((e) => e.kind).reverse()).toEqual(['turn.started', 'approval.requested', 'approval.resolved', 'turn.completed', 'turn.started']);
  });

  it('ignores panes that no longer exist', () => {
    const { store, p } = setup();
    new ProjectEventRecorder({ store, log }).onAgentEvent('gone', { type: 'error', message: 'x' });
    expect(store.events.list(p.id)).toEqual([]);
  });
});
