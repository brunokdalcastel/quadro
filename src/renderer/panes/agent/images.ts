import { IMAGE_TYPES, MAX_IMAGES, MAX_IMAGE_BASE64, MAX_THUMB_CHARS, type ImageAttachment } from '../../../shared/images.js';

/** Longest side sent to the CLIs; larger images are scaled down (vision models downscale anyway). */
export const MAX_SIDE = 1568;
const THUMB_SIDE = 112;
const PNG_BUDGET = 1_500_000;

export interface Attachment extends ImageAttachment {
  id: number;
  name: string;
}

/** Scales (w, h) down so the longest side is at most `max`; never scales up. */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number } {
  const longest = Math.max(w, h);
  if (longest <= max || longest === 0) return { w, h };
  const f = max / longest;
  return { w: Math.max(1, Math.round(w * f)), h: Math.max(1, Math.round(h * f)) };
}

export function isSupportedImage(type: string): boolean {
  return (IMAGE_TYPES as readonly string[]).includes(type);
}

/** How many more images fit, given the ones already attached. */
export function roomLeft(current: number): number {
  return Math.max(0, MAX_IMAGES - current);
}

function draw(bitmap: ImageBitmap, w: number, h: number, flatten: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('não foi possível processar a imagem');
  if (flatten) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(bitmap, 0, 0, w, h);
  return canvas;
}

const base64Of = (dataUrl: string): string => dataUrl.slice(dataUrl.indexOf(',') + 1);
let nextId = 1;

/** Decodes, scales and re-encodes a picked/pasted/dropped file; also builds the chat preview. */
export async function prepareImage(file: File): Promise<Attachment> {
  if (!isSupportedImage(file.type)) throw new Error(`formato não suportado (${file.type || 'desconhecido'}). Use PNG, JPEG, GIF ou WebP.`);
  const bitmap = await createImageBitmap(file);
  try {
    const { w, h } = fitWithin(bitmap.width, bitmap.height, MAX_SIDE);
    // Keep transparency (PNG) when it stays small; otherwise JPEG on a white background.
    let mediaType: ImageAttachment['mediaType'] = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    let data = base64Of(draw(bitmap, w, h, mediaType === 'image/jpeg').toDataURL(mediaType, 0.88));
    if (mediaType === 'image/png' && data.length > PNG_BUDGET) {
      mediaType = 'image/jpeg';
      data = base64Of(draw(bitmap, w, h, true).toDataURL('image/jpeg', 0.86));
    }
    if (data.length > MAX_IMAGE_BASE64) throw new Error('imagem grande demais mesmo depois de reduzir');
    const t = fitWithin(bitmap.width, bitmap.height, THUMB_SIDE);
    let thumb = draw(bitmap, t.w, t.h, true).toDataURL('image/jpeg', 0.6);
    if (thumb.length > MAX_THUMB_CHARS) thumb = draw(bitmap, Math.round(t.w / 2) || 1, Math.round(t.h / 2) || 1, true).toDataURL('image/jpeg', 0.5);
    return { id: nextId++, name: file.name || 'imagem', mediaType, data, thumb };
  } finally {
    bitmap.close();
  }
}
