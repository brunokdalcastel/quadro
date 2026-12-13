import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Pane } from '../../shared/types.js';
import { openDb } from '../store/db.js';
import { createMemoryRepo } from '../store/repos/memoryRepo.js';
import { createStore } from '../store/index.js';
import { MemoryError, ProjectMemoryService } from './projectMemory.js';

type AgentPane = Extract<Pane, { kind: 'agent' }>;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'quadro-mem-'));
  dirs.push(dir);
  const store = createStore(openDb(':memory:'));
  const projectId = store.projects.open(dir).id;
  const lead = store.panes.create({ projectId, kind: 'agent', title: 'Líder', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'master', permissionMode: 'auto' } }) as AgentPane;
  const topics: string[] = [];
  let t = 1000;
  const svc = new ProjectMemoryService({ store, router: { broadcast: (topic: string) => void topics.push(topic) } as never, now: () => t++ });
  return { dir, store, projectId, lead, svc, topics };
}

describe('memoryRepo', () => {
  it('keeps at most 50 facts and 8 KB, and only the newest 500 decisions', () => {
    const store = createStore(openDb(':memory:'));
    const repo = createMemoryRepo(store.db, 3);
    for (let i = 0; i < 50; i++) repo.addFact('p', `fato ${i}`, 'x', i);
    expect(() => repo.addFact('p', 'um a mais', 'x', 99)).toThrow(/at most 50/);
    const big = createMemoryRepo(store.db);
    expect(() => big.addFact('q', 'a'.repeat(8 * 1024 + 1), 'x', 1)).toThrow(/limit is 8192/);
    for (let i = 0; i < 5; i++) repo.addDecision('p', { ts: i, decision: `d${i}`, why: '', by: 'x' });
    expect(repo.decisions('p').map((d) => d.decision)).toEqual(['d2', 'd3', 'd4']);
    const f = repo.facts('p')[0]!;
    expect(repo.updateFact('p', f.id, ' novo ')?.text).toBe('novo');
    expect(repo.deleteFact('p', f.id)).toBe(true);
    expect(repo.deleteFact('p', f.id)).toBe(false);
  });
});

describe('ProjectMemoryService', () => {
  it('remembers facts, records decisions on the timeline and renders for a worker by policy', () => {
    const { store, projectId, lead, svc, topics } = setup();
    expect(svc.remember(lead, 'Testes com npm test').facts).toBe(1);
    svc.decide(lead, 'Usar zod', 'já está no projeto');
    expect(topics).toEqual(['memory.changed', 'memory.changed']);
    expect(store.events.list(projectId, { kinds: ['decision'] })[0]?.data).toEqual({ decision: 'Usar zod' });
    expect(svc.get(projectId).decisions[0]).toMatchObject({ by: '#1 Líder', teamId: lead.id });
    expect(svc.forWorker(projectId, 'none')).toBeUndefined();
    expect(svc.forWorker(projectId, 'facts')).toBe('Facts:\n- Testes com npm test');
    expect(svc.forWorker(projectId, 'facts+decisions')).toContain('Usar zod (why: já está no projeto)');
    expect(svc.read(projectId)).toMatchObject({ facts: 1, decisions: 1 });
  });
  it('refuses a secret typed in Settings and exports only on save', () => {
    const { dir, projectId, lead, svc } = setup();
    const f = svc.remember(lead, 'porta 5432').fact;
    expect(() => svc.updateFact(projectId, f.id, 'senha: hunter2hunter2')).toThrow(MemoryError);
    const p = svc.exportPreview(projectId);
    expect(p).toMatchObject({ path: join(dir, '.quadro', 'memoria.md'), exists: false });
    expect(p.content).toContain('- porta 5432');
    svc.exportSave(projectId);
    expect(readFileSync(p.path, 'utf8')).toBe(p.content);
    expect(svc.exportPreview(projectId).exists).toBe(true);
  });
});
