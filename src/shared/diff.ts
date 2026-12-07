/** Unified diff parsing for the "Mudanças" tab (B2). Pure: shared by the daemon and its tests. */

export const DIFF_FILE_CAP = 256 * 1024;
export const DIFF_TOTAL_CAP = 2 * 1024 * 1024;
export const DIFF_MAX_FILES = 300;

export type DiffLineKind = '+' | '-' | ' ';
export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}
export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}
export interface DiffFile {
  path: string;
  oldPath?: string;
  status: 'A' | 'M' | 'D' | 'R';
  binary: boolean;
  hunks: DiffHunk[];
  /** Lines were dropped because the file passed DIFF_FILE_CAP. */
  truncated: boolean;
  added: number;
  removed: number;
}

/** Undoes git's C-style quoting of paths with special characters ("a\tb", octal UTF-8 bytes). */
export function unquoteGitPath(s: string): string {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const body = s.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  const enc = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const c = body[i] as string;
    if (c !== '\\') {
      // Surrogate pairs: encode the whole code point.
      const cp = body.codePointAt(i) ?? 0;
      const ch = String.fromCodePoint(cp);
      for (const b of enc.encode(ch)) bytes.push(b);
      i += ch.length - 1;
      continue;
    }
    const n = body[i + 1] ?? '';
    if (/[0-7]/.test(n)) {
      const oct = body.slice(i + 1, i + 4);
      bytes.push(parseInt(oct, 8));
      i += 3;
    } else {
      bytes.push(simple[n] ?? n.charCodeAt(0));
      i += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Quotes a path the way git does when it has characters that would break the header lines. */
function quotePath(p: string): string {
  return /["\\\t\n\r]/.test(p) ? JSON.stringify(p) : p;
}

/** Path from a `--- a/x` / `+++ b/x` line; undefined for /dev/null. */
function sidePath(rest: string): string | undefined {
  const p = unquoteGitPath(rest.replace(/\t.*$/, '').trim());
  if (p === '/dev/null') return undefined;
  return p.replace(/^[ab]\//, '');
}

/** `diff --git a/P b/P` without renames: both halves are the same path. */
function headerPath(rest: string): string {
  if (rest.startsWith('"')) {
    const end = rest.indexOf('" ', 1);
    if (end > 0) return unquoteGitPath(rest.slice(0, end + 1)).replace(/^a\//, '');
  }
  const len = (rest.length - 5) / 2;
  if (Number.isInteger(len) && len > 0) return rest.slice(2, 2 + len);
  const m = / b\/(.*)$/.exec(rest);
  return m?.[1] ?? rest;
}

/**
 * Splits `git diff` output into files. Every file keeps at most DIFF_FILE_CAP bytes of lines (then `truncated`),
 * and at most DIFF_MAX_FILES files are returned. CR at line ends (CRLF files) is dropped for display.
 */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | undefined;
  let hunk: DiffHunk | undefined;
  let bytes = 0;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      if (files.length >= DIFF_MAX_FILES) break;
      cur = { path: headerPath(line.slice(11)), status: 'M', binary: false, hunks: [], truncated: false, added: 0, removed: 0 };
      files.push(cur);
      hunk = undefined;
      bytes = 0;
      continue;
    }
    if (!cur) continue;
    if (!hunk) {
      if (line.startsWith('new file mode')) cur.status = 'A';
      else if (line.startsWith('deleted file mode')) cur.status = 'D';
      else if (line.startsWith('rename from ')) {
        cur.status = 'R';
        cur.oldPath = unquoteGitPath(line.slice(12));
      } else if (line.startsWith('rename to ')) cur.path = unquoteGitPath(line.slice(10));
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') cur.binary = true;
      else if (line.startsWith('--- ')) {
        const p = sidePath(line.slice(4));
        if (p === undefined) cur.status = 'A';
      } else if (line.startsWith('+++ ')) {
        const p = sidePath(line.slice(4));
        if (p === undefined) cur.status = 'D';
        else cur.path = p;
      }
    }
    if (line.startsWith('@@')) {
      hunk = { header: line, lines: [] };
      if (!cur.truncated) cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const k = line[0];
    if (k !== '+' && k !== '-' && k !== ' ') continue; // "\ No newline at end of file" and noise
    if (k === '+') cur.added++;
    if (k === '-') cur.removed++;
    if (cur.truncated) continue;
    bytes += line.length + 1;
    if (bytes > DIFF_FILE_CAP) {
      cur.truncated = true;
      continue;
    }
    hunk.lines.push({ kind: k, text: line.slice(1) });
  }
  return files;
}

/** A synthetic "new file" diff (every line `+`), used for untracked files git diff does not show. */
export function newFileDiff(path: string, content: string): string {
  const a = quotePath(`a/${path}`);
  const b = quotePath(`b/${path}`);
  const head = `diff --git ${a} ${b}\nnew file mode 100644\n`;
  if (content === '') return head;
  const body = content.split('\n');
  const noEol = body.at(-1) !== '';
  if (!noEol) body.pop();
  return (
    `${head}--- /dev/null\n+++ ${b}\n@@ -0,0 +1,${body.length} @@\n` +
    body.map((l) => `+${l}`).join('\n') +
    '\n' +
    (noEol ? '\\ No newline at end of file\n' : '')
  );
}
