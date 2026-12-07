import { describe, expect, it } from 'vitest';
import { DIFF_FILE_CAP, DIFF_MAX_FILES, newFileDiff, parseUnifiedDiff, unquoteGitPath } from './diff.js';

const modified = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,3 @@ function x() {',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('parses a modified file', () => {
    const [f] = parseUnifiedDiff(modified);
    expect(f).toMatchObject({ path: 'src/a.ts', status: 'M', binary: false, truncated: false, added: 1, removed: 1 });
    expect(f?.hunks).toHaveLength(1);
    expect(f?.hunks[0]?.header).toBe('@@ -1,3 +1,3 @@ function x() {');
    expect(f?.hunks[0]?.lines).toEqual([
      { kind: ' ', text: 'one' },
      { kind: '-', text: 'two' },
      { kind: '+', text: 'TWO' },
      { kind: ' ', text: 'three' },
    ]);
  });

  it('parses new and deleted files', () => {
    const text = [
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      'index 0000000..3333333',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1,2 @@',
      '+a',
      '+b',
      'diff --git a/old.txt b/old.txt',
      'deleted file mode 100644',
      'index 4444444..0000000',
      '--- a/old.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
    ].join('\n');
    const files = parseUnifiedDiff(text);
    expect(files.map((f) => [f.path, f.status, f.added, f.removed])).toEqual([
      ['new.txt', 'A', 2, 0],
      ['old.txt', 'D', 0, 1],
    ]);
  });

  it('parses a rename', () => {
    const text = ['diff --git a/x.txt b/y.txt', 'similarity index 100%', 'rename from x.txt', 'rename to y.txt'].join('\n');
    expect(parseUnifiedDiff(text)).toEqual([
      { path: 'y.txt', oldPath: 'x.txt', status: 'R', binary: false, hunks: [], truncated: false, added: 0, removed: 0 },
    ]);
  });

  it('marks binary files and reads the path from the header', () => {
    const text = ['diff --git a/img dir/p.png b/img dir/p.png', 'new file mode 100644', 'index 0000000..5555555', 'Binary files /dev/null and b/img dir/p.png differ'].join('\n');
    expect(parseUnifiedDiff(text)[0]).toMatchObject({ path: 'img dir/p.png', status: 'A', binary: true, hunks: [] });
  });

  it('ignores "\\ No newline at end of file"', () => {
    const text = ['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1 +1 @@', '-x', '\\ No newline at end of file', '+y', '\\ No newline at end of file'].join('\n');
    expect(parseUnifiedDiff(text)[0]?.hunks[0]?.lines).toEqual([
      { kind: '-', text: 'x' },
      { kind: '+', text: 'y' },
    ]);
  });

  it('drops the CR of CRLF lines', () => {
    const [f] = parseUnifiedDiff(modified.replace(/\n/g, '\r\n'));
    expect(f?.path).toBe('src/a.ts');
    expect(f?.hunks[0]?.lines[1]).toEqual({ kind: '-', text: 'two' });
  });

  it('caps a large file but keeps counting lines', () => {
    const n = Math.ceil(DIFF_FILE_CAP / 100) + 50;
    const big = 'x'.repeat(99);
    const text = ['diff --git a/big b/big', '--- a/big', '+++ b/big', `@@ -0,0 +1,${n} @@`, ...Array.from({ length: n }, () => `+${big}`)].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f?.truncated).toBe(true);
    expect(f?.added).toBe(n);
    const kept = f?.hunks[0]?.lines.length ?? 0;
    expect(kept).toBeLessThan(n);
    expect(kept * 101).toBeLessThanOrEqual(DIFF_FILE_CAP);
  });

  it('returns at most DIFF_MAX_FILES files', () => {
    const one = (i: number): string => `diff --git a/f${i} b/f${i}\n--- a/f${i}\n+++ b/f${i}\n@@ -1 +1 @@\n-a\n+b\n`;
    const text = Array.from({ length: DIFF_MAX_FILES + 5 }, (_, i) => one(i)).join('');
    expect(parseUnifiedDiff(text)).toHaveLength(DIFF_MAX_FILES);
  });

  it('reads quoted paths', () => {
    const text = ['diff --git "a/t\\tab.txt" "b/t\\tab.txt"', '--- "a/t\\tab.txt"', '+++ "b/t\\tab.txt"', '@@ -1 +1 @@', '-a', '+b'].join('\n');
    expect(parseUnifiedDiff(text)[0]?.path).toBe('t\tab.txt');
  });
});

describe('unquoteGitPath', () => {
  it('decodes octal UTF-8 bytes and escapes', () => {
    expect(unquoteGitPath('"a\\303\\247\\303\\243o.txt"')).toBe('ação.txt');
    expect(unquoteGitPath('"x\\"y\\\\z"')).toBe('x"y\\z');
    expect(unquoteGitPath('plain.txt')).toBe('plain.txt');
  });
});

describe('newFileDiff', () => {
  it('round-trips through the parser', () => {
    const [f] = parseUnifiedDiff(newFileDiff('dir/n.txt', 'a\nb\n'));
    expect(f).toMatchObject({ path: 'dir/n.txt', status: 'A', added: 2, removed: 0 });
    expect(f?.hunks[0]?.lines).toEqual([
      { kind: '+', text: 'a' },
      { kind: '+', text: 'b' },
    ]);
  });

  it('handles no trailing newline, empty files and odd names', () => {
    expect(parseUnifiedDiff(newFileDiff('n', 'a\nb'))[0]?.added).toBe(2);
    expect(parseUnifiedDiff(newFileDiff('e.txt', ''))[0]).toMatchObject({ path: 'e.txt', status: 'A', hunks: [] });
    expect(parseUnifiedDiff(newFileDiff('with space.txt', 'x\n'))[0]?.path).toBe('with space.txt');
    expect(parseUnifiedDiff(newFileDiff('q"uote.txt', 'x\n'))[0]?.path).toBe('q"uote.txt');
  });
});
