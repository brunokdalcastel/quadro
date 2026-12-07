/** Lower case without diacritics ("Ação" → "acao"), for comparisons that ignore case and accents. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * `fold` of `text` plus, for each UTF-16 index of the folded string, the UTF-16 index in `text` of the character
 * it came from, so a match found in the folded string maps back to the original.
 */
export function foldIndexed(text: string): { flat: string; owner: number[] } {
  let flat = '';
  const owner: number[] = [];
  let at = 0;
  for (const c of text) {
    const f = fold(c);
    flat += f;
    for (let k = 0; k < f.length; k++) owner.push(at);
    at += c.length;
  }
  owner.push(at); // one past the end, so `owner[end]` is valid
  return { flat, owner };
}

/** Maps the folded range [start, end) back to a [start, end) range of the original text (whole characters). */
export function originalRange(owner: readonly number[], start: number, end: number): [number, number] {
  const from = owner[start] ?? 0;
  const last = owner[end - 1] ?? from;
  let k = end;
  while (k < owner.length - 1 && (owner[k] ?? 0) <= last) k++;
  return [from, owner[k] ?? last + 1];
}
