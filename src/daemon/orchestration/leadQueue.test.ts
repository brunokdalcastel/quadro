import { describe, expect, it } from 'vitest';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import {
  dropLeadQueue,
  LEAD_QUEUE_MAX,
  pushLeadMessage,
  queuedCount,
  readLeadQueue,
  requeueLeadMessages,
  takeLeadMessages,
} from './leadQueue.js';

const settings = () => createStore(openDb(':memory:')).settings;

describe('leadQueue', () => {
  it('queues per lead and per project, in order', () => {
    const s = settings();
    expect(pushLeadMessage(s, 'P', 'a', 'm1')).toBe(1);
    expect(pushLeadMessage(s, 'P', 'a', 'm2')).toBe(2);
    pushLeadMessage(s, 'P', 'b', 'x');
    pushLeadMessage(s, 'Q', 'a', 'other project');
    expect(queuedCount(s, 'P', 'a')).toBe(2);
    expect(takeLeadMessages(s, 'P', 'a')).toEqual(['m1', 'm2']);
    expect(queuedCount(s, 'P', 'a')).toBe(0);
    expect(takeLeadMessages(s, 'P', 'a')).toEqual([]);
    expect(readLeadQueue(s, 'P')).toEqual({ b: ['x'] });
    expect(readLeadQueue(s, 'Q')).toEqual({ a: ['other project'] });
  });

  it('survives a reopened store (persisted in settings)', () => {
    const db = openDb(':memory:');
    pushLeadMessage(createStore(db).settings, 'P', 'a', 'm1');
    expect(queuedCount(createStore(db).settings, 'P', 'a')).toBe(1);
  });

  it('requeues in front, drops a lead, removes the key when empty', () => {
    const s = settings();
    pushLeadMessage(s, 'P', 'a', 'late');
    requeueLeadMessages(s, 'P', 'a', ['first']);
    expect(readLeadQueue(s, 'P')['a']).toEqual(['first', 'late']);
    dropLeadQueue(s, 'P', 'a');
    expect(s.get('coordinator.leadQueue.P')).toBeUndefined();
  });

  it('keeps the newest messages up to the limit and ignores garbage', () => {
    const s = settings();
    for (let i = 0; i < LEAD_QUEUE_MAX + 5; i++) pushLeadMessage(s, 'P', 'a', `m${i}`);
    const q = readLeadQueue(s, 'P')['a'] ?? [];
    expect(q).toHaveLength(LEAD_QUEUE_MAX);
    expect(q[0]).toBe('m5');
    s.set('coordinator.leadQueue.Z', { a: ['ok', 3, null], b: 'x' });
    expect(readLeadQueue(s, 'Z')).toEqual({ a: ['ok'] });
  });
});
