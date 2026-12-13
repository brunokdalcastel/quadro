import { describe, expect, it } from 'vitest';
import { nullLogger } from '../log.js';
import { RpcRouter } from '../server/rpc.js';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { SecretError, SecretGate } from './secretGate.js';

function setup() {
  const store = createStore(openDb(':memory:'));
  const router = new RpcRouter(nullLogger);
  const topics: { topic: string; data: any }[] = [];
  router.addConnection({ send: (t) => topics.push(JSON.parse(t) as { topic: string; data: unknown }) });
  let now = 1_000_000;
  const gate = new SecretGate({ store, router, log: nullLogger, now: () => now });
  const projectId = store.projects.open('C:\\proj').id;
  const lead = store.panes.create({ projectId, kind: 'agent', title: 'Líder', rect: { x: 0, y: 0, w: 10, h: 10 }, config: { agent: 'claude', role: 'master', permissionMode: 'auto' } });
  return { store, topics, gate, projectId, lead, at: (t: number) => (now = t) };
}

const SECRET = 'deploy com AKIAIOSFODNN7EXAMPLE';

describe('SecretGate', () => {
  it('lets clean texts through', () => {
    const { gate, lead } = setup();
    expect(() => gate.check(lead.id, ['rode os testes'])).not.toThrow();
  });

  it('refuses a secret, records the kind only and offers a one-time release', () => {
    const { gate, lead, store, projectId, topics } = setup();
    expect(() => gate.check(lead.id, [SECRET])).toThrow(SecretError);
    const ev = store.events.list(projectId, { kinds: ['secret.blocked'] });
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev)).not.toContain('IOSFODNN7');
    const n = topics.find((t) => t.topic === 'notify');
    expect(n?.data.action).toEqual({ label: 'Liberar só esta vez', method: 'secrets.release', paneId: lead.id });
    expect(n?.data.message).not.toContain('IOSFODNN7');
  });

  it('a release lets the same text through once', () => {
    const { gate, lead, store, projectId } = setup();
    expect(() => gate.check(lead.id, [SECRET])).toThrow();
    expect(gate.release(lead.id)).toBe(true);
    expect(() => gate.check(lead.id, [`${SECRET} e outra coisa`])).toThrow(); // another text
    expect(gate.release(lead.id)).toBe(true);
    expect(() => gate.check(lead.id, [`${SECRET} e outra coisa`])).not.toThrow();
    expect(() => gate.check(lead.id, [`${SECRET} e outra coisa`])).toThrow(); // only once
    expect(store.events.list(projectId, { kinds: ['secret.released'] })).toHaveLength(2);
  });

  it('a release expires after 10 minutes and needs a refusal first', () => {
    const { gate, lead, at } = setup();
    expect(gate.release(lead.id)).toBe(false);
    expect(() => gate.check(lead.id, [SECRET])).toThrow();
    at(1_000_000 + 11 * 60_000);
    expect(gate.release(lead.id)).toBe(false);
  });

  it('texts typed in the UI are refused without the release button', () => {
    const { gate, lead, topics } = setup();
    expect(() => gate.check(lead.id, [SECRET], { releasable: false })).toThrow(SecretError);
    expect(topics.some((t) => t.topic === 'notify')).toBe(false);
    expect(gate.release(lead.id)).toBe(false);
  });
});
