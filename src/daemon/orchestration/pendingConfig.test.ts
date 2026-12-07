import { describe, expect, it } from 'vitest';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { dropPendingConfig, readPendingConfig, readPendingConfigs, setPendingConfig, takePendingConfig } from './pendingConfig.js';

const settings = () => createStore(openDb(':memory:')).settings;

describe('pendingConfig', () => {
  it('round-trips per lead and per project, merging later changes', () => {
    const s = settings();
    setPendingConfig(s, 'P', 'a', { agent: 'codex' });
    expect(setPendingConfig(s, 'P', 'a', { model: 'gpt-x' })).toEqual({ agent: 'codex', model: 'gpt-x' });
    setPendingConfig(s, 'Q', 'a', { permissionMode: 'auto' });
    expect(readPendingConfig(s, 'P', 'a')).toEqual({ agent: 'codex', model: 'gpt-x' });
    expect(takePendingConfig(s, 'P', 'a')).toEqual({ agent: 'codex', model: 'gpt-x' });
    expect(takePendingConfig(s, 'P', 'a')).toBeUndefined();
    expect(s.get('coordinator.pendingConfig.P')).toBeUndefined();
    expect(readPendingConfigs(s, 'Q')).toEqual({ a: { permissionMode: 'auto' } });
    dropPendingConfig(s, 'Q', 'a');
    expect(readPendingConfigs(s, 'Q')).toEqual({});
  });

  it('ignores corrupted values', () => {
    const s = settings();
    s.set('coordinator.pendingConfig.P', ['nope']);
    expect(readPendingConfigs(s, 'P')).toEqual({});
    s.set('coordinator.pendingConfig.P', { a: 'x', b: { agent: 'gpt', model: 3 }, c: { agent: 'claude', model: 'opus', extra: 1 } });
    expect(readPendingConfigs(s, 'P')).toEqual({ c: { agent: 'claude', model: 'opus' } });
  });
});
