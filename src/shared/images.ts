import { z } from 'zod';

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const MAX_IMAGES = 20;
/** Max base64 of all the images in one message: keeps the request well under the 32 MB the model APIs take. */
export const MAX_TOTAL_IMAGES_BASE64 = 24 * 1024 * 1024;
/** Max base64 length of one image sent to a CLI (about 5 MB of bytes). */
export const MAX_IMAGE_BASE64 = 7 * 1024 * 1024;
/** Max length of the small preview kept in the chat history (data URL). */
export const MAX_THUMB_CHARS = 24 * 1024;

export const ImageAttachmentSchema = z.object({
  mediaType: z.enum(IMAGE_TYPES),
  /** Base64 of the image bytes, without the `data:` prefix. */
  data: z.string().min(1).max(MAX_IMAGE_BASE64),
  /** Small JPEG data URL shown in the chat and kept in the transcript. */
  thumb: z.string().max(MAX_THUMB_CHARS).optional(),
});
export type ImageAttachment = z.infer<typeof ImageAttachmentSchema>;

/** Sum of the base64 lengths of the images. */
export function imagesBase64Size(images: readonly Pick<ImageAttachment, 'data'>[]): number {
  return images.reduce((n, i) => n + i.data.length, 0);
}
