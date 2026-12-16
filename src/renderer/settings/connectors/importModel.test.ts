import { describe, expect, it } from 'vitest';
import type { ImportCandidate } from '../../../shared/connectors.js';
import { defaultSelection, keysToImport } from './importModel.js';

const ok = (key: string, extra: Partial<ImportCandidate> = {}, command = 'npx', args = [key]): ImportCandidate => ({
  key,
  origin: 'codex',
  serverName: key,
  status: 'ok',
  preview: { name: key, command, args, env: {}, secretNames: [] },
  warnings: [],
  ...extra,
});

describe('import selection', () => {
  const items: ImportCandidate[] = [
    ok('a'),
    ok('b', { alreadyAdded: 'b' }),
    ok('c', { disabledThere: true }),
    { key: 'r', origin: 'codex', serverName: 'r', status: 'remote', warnings: [] },
    ok('d', {}, 'NPX', ['a']),
  ];

  it('checks importable servers that are on in their CLI', () => {
    expect([...defaultSelection(items)]).toEqual(['a', 'd']);
  });

  it('sends checked importable keys once per command line', () => {
    expect(keysToImport(items, new Set(['a', 'b', 'c', 'r', 'd']))).toEqual(['a', 'c']);
    expect(keysToImport(items, new Set(['d']))).toEqual(['d']);
  });
});
