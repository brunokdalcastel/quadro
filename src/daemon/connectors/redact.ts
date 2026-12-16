import { capText } from '../store/repos/transcriptRepo.js';

/** Secrets shorter than this are not masked (too likely to hit ordinary words). */
export const REDACT_MIN_LENGTH = 6;
export const REDACTED = '•••';

/** The forms a secret can take in a server's output: as is, base64 and URL-encoded. */
function formsOf(secret: string): string[] {
  const forms = new Set<string>([secret]);
  const b64 = Buffer.from(secret, 'utf8').toString('base64');
  forms.add(b64);
  forms.add(b64.replace(/=+$/, ''));
  forms.add(encodeURIComponent(secret));
  return [...forms].filter((f) => f.length >= REDACT_MIN_LENGTH);
}

/** Replaces every secret (≥ {@link REDACT_MIN_LENGTH} chars) and its base64/URL-encoded forms with `•••`. Pure. */
export function redact(text: string, secrets: readonly string[]): string {
  const forms = secrets.filter((s) => s.length >= REDACT_MIN_LENGTH).flatMap(formsOf);
  if (forms.length === 0 || text === '') return text;
  // Longest first, so a form that contains another is replaced whole.
  forms.sort((a, b) => b.length - a.length);
  let out = text;
  for (const f of forms) out = out.split(f).join(REDACTED);
  return out;
}

/** Cuts `text` to at most `maxBytes` UTF-8 bytes (whole characters) and says how much was left out. Pure. */
export function capOutput(text: string, maxBytes: number): string {
  const total = Buffer.byteLength(text);
  if (total <= maxBytes) return text;
  const note = `\n[… saída cortada: ${total} bytes, mostrando ${maxBytes}]`;
  return capText(text, Math.max(0, maxBytes - Buffer.byteLength(note))) + note;
}
