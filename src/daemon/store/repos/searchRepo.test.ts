import { describe, expect, it } from 'vitest';
import { openDb } from '../db.js';
import { createStore } from '../index.js';
import { makeSnippet, searchTerms, toMatchQuery } from './searchRepo.js';

const rect = { x: 0, y: 0, w: 100, h: 80 };

function setup() {
  const store = createStore(openDb(':memory:'));
  const p = store.projects.open('C:\\proj');
  const agent = store.panes.create({ projectId: p.id, kind: 'agent', title: 'Dev', rect, config: { agent: 'claude', role: 'solo', permissionMode: 'auto' } });
  return { store, p, agent };
}

describe('transcript.append', () => {
  it('returns the seq of the last appended item (the live event carries it, so search can find it)', () => {
    const { store, agent } = setup();
    expect(store.transcript.append(agent.id, [])).toBeUndefined();
    const a = store.transcript.append(agent.id, [{ kind: 'user', text: 'um' }]);
    const b = store.transcript.append(agent.id, [{ kind: 'text', text: 'dois' }, { kind: 'text', text: 'tres' }]);
    expect(b).toBe((a ?? 0) + 2);
    expect(store.transcript.listBefore(agent.id, undefined, 10).at(-1)?.seq).toBe(b);
  });
});

describe('toMatchQuery', () => {
  it('quotes and ANDs terms, prefix only from 3 characters', () => {
    expect(toMatchQuery('ação  de teste')).toBe('"ação"* AND "de" AND "teste"*');
  });
  it('neutralizes quotes, operators and FTS syntax', () => {
    expect(toMatchQuery('"foo" OR bar* (x) NEAR:1 ^y')).toBe('"foo"* AND "OR" AND "bar"* AND "x" AND "NEAR1"* AND "y"');
    expect(toMatchQuery('  "" * - ')).toBeNull();
    expect(toMatchQuery('')).toBeNull();
  });
  it('keeps at most 12 terms', () => {
    expect(searchTerms(Array.from({ length: 20 }, (_, i) => `t${i}`).join(' '))).toHaveLength(12);
  });
});

describe('makeSnippet', () => {
  it('finds terms without case or accents and returns ranges into the snippet', () => {
    const s = makeSnippet('A AÇÃO foi feita', ['acao']);
    expect(s.text).toBe('A AÇÃO foi feita');
    expect(s.ranges).toEqual([[2, 6]]);
    expect(s.text.slice(2, 6)).toBe('AÇÃO');
  });
  it('cuts around the first match with ellipses and offsets that still point at the term', () => {
    const text = `${'x'.repeat(100)} alvo ${'y'.repeat(100)}`;
    const s = makeSnippet(text, ['alvo'], 10);
    expect(s.text.startsWith('…')).toBe(true);
    expect(s.text.endsWith('…')).toBe(true);
    const [r] = s.ranges;
    expect(r && s.text.slice(r[0], r[1])).toBe('alvo');
  });
  it('handles text with emoji (UTF-16 offsets) and whitespace', () => {
    const s = makeSnippet('🙂\nolá mundo', ['ola', 'mun']);
    expect(s.text).toBe('🙂 olá mundo');
    expect(s.ranges.map(([a, b]) => s.text.slice(a, b))).toEqual(['olá', 'mun']);
  });
  it('without a match returns the start of the text', () => {
    expect(makeSnippet('abc', ['zzz'])).toEqual({ text: 'abc', ranges: [] });
  });
});

describe('search repo', () => {
  it('matches without accents, by prefix, newest first, only indexed kinds', () => {
    const { store, p, agent } = setup();
    store.transcript.append(agent.id, [{ kind: 'user', text: 'Corrija a ação do botão' }], 1000);
    store.transcript.append(agent.id, [{ kind: 'text', text: 'A acao foi corrigida' }], 2000);
    store.transcript.append(agent.id, [{ kind: 'tool.end', text: 'acao no output da ferramenta' }], 3000);
    const hits = store.search.search(p.id, 'acao corri');
    expect(hits.map((h) => h.ts)).toEqual([2000, 1000]);
    expect(hits[0]).toMatchObject({ source: 'transcript', paneId: agent.id, paneNumber: agent.number, paneTitle: 'Dev', seq: 2 });
    expect(store.search.search(p.id, 'ferramenta')).toEqual([]);
  });

  it('survives FTS syntax in the input', () => {
    const { store, p, agent } = setup();
    store.transcript.append(agent.id, [{ kind: 'text', text: 'deploy OR rollback' }]);
    expect(() => store.search.search(p.id, '"deploy" OR) (* NEAR')).not.toThrow();
    expect(store.search.search(p.id, 'deploy OR')).toHaveLength(1);
    expect(store.search.search(p.id, '***')).toEqual([]);
  });

  it('drops deleted rows from the index (trim, clear and pane delete)', () => {
    const { store, p, agent } = setup();
    store.transcript.append(agent.id, [{ kind: 'text', text: 'efêmero' }]);
    expect(store.search.search(p.id, 'efemero')).toHaveLength(1);
    store.transcript.clear(agent.id);
    expect(store.search.search(p.id, 'efemero')).toEqual([]);
    store.transcript.append(agent.id, [{ kind: 'text', text: 'cascata' }]);
    store.panes.delete(agent.id);
    expect(store.search.search(p.id, 'cascata')).toEqual([]);
    expect((store.db.prepare("SELECT COUNT(*) AS c FROM transcript_fts WHERE transcript_fts MATCH 'cascata'").get() as { c: number }).c).toBe(0);
  });

  it('archiving moves matches to the archive source with the session id', () => {
    const { store, p, agent } = setup();
    store.transcript.append(agent.id, [{ kind: 'text', text: 'conversa antiga' }]);
    store.transcript.archive(agent.id, 'sess-1');
    expect(store.search.search(p.id, 'antiga')).toEqual([expect.objectContaining({ source: 'archive', sessionId: 'sess-1', seq: 1 })]);
    store.transcript.restore(agent.id, 'sess-1');
    expect(store.search.search(p.id, 'antiga')).toEqual([expect.objectContaining({ source: 'transcript' })]);
  });

  it('indexes notes and follows their edits', () => {
    const { store, p } = setup();
    const note = store.panes.create({ projectId: p.id, kind: 'note', rect, config: {} });
    store.notes.save(note.id, 'lista de compras', 5);
    expect(store.search.search(p.id, 'compras')).toEqual([expect.objectContaining({ source: 'note', paneId: note.id, ts: 5 })]);
    store.notes.save(note.id, 'lista de tarefas', 6);
    expect(store.search.search(p.id, 'compras')).toEqual([]);
    expect(store.search.search(p.id, 'tarefas')).toHaveLength(1);
  });

  it('filters by project', () => {
    const { store, p, agent } = setup();
    const other = store.projects.open('C:\\other');
    const o = store.panes.create({ projectId: other.id, kind: 'agent', rect, config: { agent: 'codex', role: 'solo', permissionMode: 'auto' } });
    store.transcript.append(agent.id, [{ kind: 'text', text: 'compartilhado aqui' }]);
    store.transcript.append(o.id, [{ kind: 'text', text: 'compartilhado ali' }]);
    expect(store.search.search(p.id, 'compartilhado').map((h) => h.paneId)).toEqual([agent.id]);
    expect(store.search.search(other.id, 'compartilhado').map((h) => h.paneId)).toEqual([o.id]);
  });
});
