import { describe, expect, it } from 'vitest';
import { linkPaneRefs, paneRefFromHref, paneRefHref, paneRefsIn } from './paneRefs.js';

describe('linkPaneRefs', () => {
  it('turns references into pane links', () => {
    expect(linkPaneRefs('Criei o [[painel:7]] e o [[painel:12]].')).toBe(
      'Criei o [painel 7](#quadro-painel-7) e o [painel 12](#quadro-painel-12).',
    );
  });

  it('accepts spaces, case, # and the English spelling', () => {
    expect(linkPaneRefs('[[ Painel : #3 ]] [[panel:4]]')).toBe('[painel 3](#quadro-painel-3) [painel 4](#quadro-painel-4)');
  });

  it('leaves inline code and fenced blocks untouched', () => {
    const text = 'use `[[painel:1]]` assim:\n```\n[[painel:2]]\n```\nveja [[painel:3]]';
    expect(linkPaneRefs(text)).toBe('use `[[painel:1]]` assim:\n```\n[[painel:2]]\n```\nveja [painel 3](#quadro-painel-3)');
  });

  it('keeps an unclosed fence as code', () => {
    expect(linkPaneRefs('a [[painel:1]]\n```\n[[painel:2]]')).toBe('a [painel 1](#quadro-painel-1)\n```\n[[painel:2]]');
  });

  it('ignores malformed references and plain text', () => {
    expect(linkPaneRefs('[[painel:]] [[painel:x]] painel 1 sem nada')).toBe('[[painel:]] [[painel:x]] painel 1 sem nada');
  });

  it('accepts the single-bracket form models sometimes write', () => {
    expect(linkPaneRefs('| **[painel 1]** | [painel:3] |')).toBe('| **[painel 1](#quadro-painel-1)** | [painel 3](#quadro-painel-3) |');
  });

  it('leaves existing markdown links alone', () => {
    expect(linkPaneRefs('[painel 2](https://x) [painel 4][ref]')).toBe('[painel 2](https://x) [painel 4][ref]');
  });

  it('normalizes leading zeros', () => {
    expect(linkPaneRefs('[[painel:007]]')).toBe('[painel 7](#quadro-painel-7)');
  });
});

describe('paneRefFromHref', () => {
  it('round-trips the generated href', () => {
    expect(paneRefFromHref(paneRefHref(42))).toBe(42);
  });

  it('rejects other links', () => {
    expect(paneRefFromHref('https://example.com')).toBeUndefined();
    expect(paneRefFromHref('#quadro-painel-')).toBeUndefined();
    expect(paneRefFromHref(undefined)).toBeUndefined();
  });
});

describe('paneRefsIn', () => {
  it('lists cited numbers once, in order', () => {
    expect(paneRefsIn('[[painel:3]] e [[painel:1]] e [[painel:3]]')).toEqual([3, 1]);
  });
});
