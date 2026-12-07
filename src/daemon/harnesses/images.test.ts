import { describe, expect, it } from 'vitest';
import type { ImageAttachment } from '../../shared/images.js';
import { acpPrompt, claudeUserContent, codexUserInput } from './images.js';

const img: ImageAttachment = { mediaType: 'image/png', data: 'QUJD' };

describe('image prompt builders', () => {
  it('claude: image blocks first, then text; empty text gets a default', () => {
    expect(claudeUserContent('oi', [img])).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }, { type: 'text', text: 'oi' }]);
    expect(claudeUserContent('  ', [img]).at(-1)).toMatchObject({ type: 'text', text: expect.stringContaining('imagem') });
    expect(claudeUserContent('só texto')).toEqual([{ type: 'text', text: 'só texto' }]);
  });
  it('codex: data URL image items then text', () => {
    expect(codexUserInput('oi', [img])).toEqual([{ type: 'image', url: 'data:image/png;base64,QUJD' }, { type: 'text', text: 'oi', text_elements: [] }]);
  });
  it('acp: native blocks when supported', () => {
    expect(acpPrompt('oi', [img], true, () => 'x')).toEqual([{ type: 'image', data: 'QUJD', mimeType: 'image/png' }, { type: 'text', text: 'oi' }]);
  });
  it('acp: falls back to local files when images are not supported', () => {
    const out = acpPrompt('oi', [img, img], false, (_i) => 'C:\\tmp\\a.png');
    expect(out).toHaveLength(1);
    expect(JSON.stringify(out)).toContain('Imagens anexadas');
    expect(JSON.stringify(out)).toContain('a.png');
  });
  it('acp: plain text when there are no images', () => {
    expect(acpPrompt('oi', [], true, () => 'x')).toEqual([{ type: 'text', text: 'oi' }]);
  });
});
