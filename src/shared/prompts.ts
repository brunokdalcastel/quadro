import { z } from 'zod';

export const PROMPT_TITLE_MAX = 200;
export const PROMPT_BODY_MAX = 64 * 1024;
export const PROMPTS_MAX = 200;

export const SavedPromptSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(PROMPT_TITLE_MAX),
  body: z.string().min(1).max(PROMPT_BODY_MAX),
  updatedAt: z.number(),
});
export type SavedPrompt = z.infer<typeof SavedPromptSchema>;

export const SavePromptSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(PROMPT_TITLE_MAX),
  body: z.string().max(PROMPT_BODY_MAX).refine((b) => b.trim().length > 0, { message: 'prompt vazio' }),
});
export type SavePrompt = z.infer<typeof SavePromptSchema>;
