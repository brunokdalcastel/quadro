import { describe, expect, it } from 'vitest';
import { capOutput, redact, REDACTED } from './redact.js';

describe('redact', () => {
  const secret = 'ghp_abcdef123456';

  it('masks the secret as is, in base64 and URL-encoded', () => {
    const b64 = Buffer.from(secret).toString('base64');
    const tricky = 'p@ss w/rd:1';
    const text = `a ${secret} b ${b64} c ${encodeURIComponent(tricky)} d`;
    const out = redact(text, [secret, tricky]);
    expect(out).toBe(`a ${REDACTED} b ${REDACTED} c ${REDACTED} d`);
    expect(out).not.toContain('abcdef');
  });

  it('masks base64 without padding and every occurrence', () => {
    const s = 'secret12'; // base64 ends with '='
    const b64 = Buffer.from(s).toString('base64').replace(/=+$/, '');
    expect(redact(`${s}/${s}/${b64}`, [s])).toBe(`${REDACTED}/${REDACTED}/${REDACTED}`);
  });

  it('leaves short secrets and empty input alone', () => {
    expect(redact('abc 12345 xyz', ['12345'])).toBe('abc 12345 xyz');
    expect(redact('', [secret])).toBe('');
    expect(redact('nothing here', [])).toBe('nothing here');
  });

  it('replaces the longest form first', () => {
    expect(redact('xx-abcdef-yy abcdefgh', ['abcdef', 'abcdefgh'])).toBe(`xx-${REDACTED}-yy ${REDACTED}`);
  });
});

describe('capOutput', () => {
  it('keeps short text and cuts long text within the byte limit, on whole characters', () => {
    expect(capOutput('olá', 100)).toBe('olá');
    const long = 'ção'.repeat(1000);
    const out = capOutput(long, 200);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(200);
    expect(out).toContain('saída cortada');
    expect(out).not.toContain('�');
  });
});
