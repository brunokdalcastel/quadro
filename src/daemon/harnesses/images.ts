import type { ImageAttachment } from '../../shared/images.js';

const DEFAULT_TEXT = 'Veja a(s) imagem(ns) anexada(s).';

/** Claude `stream-json` user message content: images first, then the text. */
export function claudeUserContent(text: string, images: readonly ImageAttachment[] = []): unknown[] {
  const blocks: unknown[] = images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }));
  const t = text.trim() === '' && images.length > 0 ? DEFAULT_TEXT : text;
  blocks.push({ type: 'text', text: t });
  return blocks;
}

/** Codex `turn/start` input items. */
export function codexUserInput(text: string, images: readonly ImageAttachment[] = []): unknown[] {
  const items: unknown[] = images.map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` }));
  const t = text.trim() === '' && images.length > 0 ? DEFAULT_TEXT : text;
  items.push({ type: 'text', text: t, text_elements: [] });
  return items;
}

const EXT: Record<ImageAttachment['mediaType'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
export const imageExtension = (mediaType: ImageAttachment['mediaType']): string => EXT[mediaType];

/**
 * ACP prompt blocks. When the agent did not advertise image support, the images are saved as files
 * (`saveImage` returns the path) and the text points to them so the agent can open them.
 */
export function acpPrompt(
  text: string,
  images: readonly ImageAttachment[],
  supportsImages: boolean,
  saveImage: (i: ImageAttachment) => string,
): unknown[] {
  if (images.length === 0) return [{ type: 'text', text }];
  if (supportsImages) {
    const t = text.trim() === '' ? DEFAULT_TEXT : text;
    return [...images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType })), { type: 'text', text: t }];
  }
  const paths = images.map((i) => saveImage(i));
  const lead = text.trim() === '' ? DEFAULT_TEXT : text;
  return [{ type: 'text', text: `${lead}\n\nImagens anexadas (arquivos locais):\n${paths.map((p) => `- ${p}`).join('\n')}` }];
}
