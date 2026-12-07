import { randomUUID } from 'node:crypto';
import { PROMPTS_MAX, SavedPromptSchema, type SavePrompt, type SavedPrompt } from '../../shared/prompts.js';
import type { SettingsRepo } from '../store/repos/settingsRepo.js';

const KEY = 'prompts.library';

export class PromptLibraryError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'BAD_REQUEST',
    message: string,
  ) {
    super(message);
  }
}

/** The user's saved prompts, kept in settings. Invalid stored entries are dropped, never fatal. */
export function listPrompts(settings: SettingsRepo): SavedPrompt[] {
  const raw = settings.get<unknown[]>(KEY);
  if (!Array.isArray(raw)) return [];
  const out: SavedPrompt[] = [];
  for (const r of raw) {
    const p = SavedPromptSchema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
}

export function getPrompt(settings: SettingsRepo, id: string): SavedPrompt {
  const p = listPrompts(settings).find((x) => x.id === id);
  if (!p) throw new PromptLibraryError('NOT_FOUND', 'prompt não encontrado');
  return p;
}

/** Creates (no id) or updates (id) a prompt. */
export function savePrompt(settings: SettingsRepo, input: SavePrompt, now = Date.now()): SavedPrompt {
  const list = listPrompts(settings);
  const title = input.title.trim();
  if (list.some((p) => p.id !== input.id && p.title.toLowerCase() === title.toLowerCase())) {
    throw new PromptLibraryError('BAD_REQUEST', `já existe um prompt chamado "${title}"`);
  }
  let saved: SavedPrompt;
  if (input.id !== undefined) {
    const i = list.findIndex((p) => p.id === input.id);
    if (i < 0) throw new PromptLibraryError('NOT_FOUND', 'prompt não encontrado');
    saved = { id: input.id, title, body: input.body, updatedAt: now };
    list[i] = saved;
  } else {
    if (list.length >= PROMPTS_MAX) throw new PromptLibraryError('BAD_REQUEST', `limite de ${PROMPTS_MAX} prompts`);
    saved = { id: `prm_${randomUUID()}`, title, body: input.body, updatedAt: now };
    list.push(saved);
  }
  settings.set(KEY, list);
  return saved;
}

export function deletePrompt(settings: SettingsRepo, id: string): void {
  const list = listPrompts(settings);
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) throw new PromptLibraryError('NOT_FOUND', 'prompt não encontrado');
  settings.set(KEY, next);
}
