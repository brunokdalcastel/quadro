import { describe, expect, it } from 'vitest';
import { openDb } from '../store/db.js';
import { createStore } from '../store/index.js';
import { deletePrompt, getPrompt, listPrompts, PromptLibraryError, savePrompt } from './promptLibrary.js';

const fresh = () => createStore(openDb(':memory:')).settings;

describe('prompt library', () => {
  it('creates, updates, lists sorted by title and deletes', () => {
    const s = fresh();
    const b = savePrompt(s, { title: 'Compras', body: 'time de pedidos' }, 1);
    const a = savePrompt(s, { title: 'Azure', body: 'arquiteto' }, 2);
    expect(listPrompts(s).map((p) => p.title)).toEqual(['Azure', 'Compras']);

    const upd = savePrompt(s, { id: b.id, title: 'Compras', body: 'novo texto' }, 3);
    expect(getPrompt(s, b.id)).toEqual({ id: b.id, title: 'Compras', body: 'novo texto', updatedAt: 3 });
    expect(upd.updatedAt).toBe(3);

    deletePrompt(s, a.id);
    expect(listPrompts(s).map((p) => p.id)).toEqual([b.id]);
  });

  it('rejects duplicate titles and unknown ids', () => {
    const s = fresh();
    savePrompt(s, { title: 'Compras', body: 'x' });
    expect(() => savePrompt(s, { title: 'compras', body: 'y' })).toThrow(PromptLibraryError);
    expect(() => savePrompt(s, { id: 'nope', title: 'Outro', body: 'y' })).toThrow(/não encontrado/);
    expect(() => deletePrompt(s, 'nope')).toThrow(/não encontrado/);
  });

  it('ignores corrupt stored entries', () => {
    const s = fresh();
    s.set('prompts.library', [{ id: 'x' }, { id: 'ok', title: 'T', body: 'B', updatedAt: 1 }, 'lixo']);
    expect(listPrompts(s).map((p) => p.id)).toEqual(['ok']);
  });
});
