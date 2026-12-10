import { describe, expect, it } from 'vitest';
import { resolveRules } from '../../shared/rules.js';
import { fileFromForm, formFromFile, formFromRules } from './rulesForm.js';

describe('rules form', () => {
  it('round-trips the defaults without the quadro group', () => {
    const f = formFromRules(resolveRules());
    expect(f.groups.map((g) => g.name)).toEqual(['testes', 'ci', 'instrucoes']);
    const r = fileFromForm(f);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.file.retryCap).toBe(3);
      expect(r.file.protected?.find((g) => g.name === 'ci')?.paths).toEqual(['.github/workflows/**', 'azure-pipelines.yml']);
      expect(r.file.testCommands).toBeUndefined();
    }
  });

  it('seeds from a draft and keeps source chips', () => {
    const f = formFromFile({ version: 1, retryCap: 5, testCommands: ['npm test'], protected: [{ name: 'testes', paths: ['x/**'] }] });
    expect(f.retryCap).toBe('5');
    expect(f.testCommands).toBe('npm test');
    expect(f.groups.find((g) => g.name === 'testes')).toMatchObject({ paths: 'x/**', source: 'projeto' });
    expect(f.groups.find((g) => g.name === 'ci')?.source).toBe('padrão');
  });

  it('rejects bad numbers, empty groups, duplicates and the quadro group', () => {
    const base = formFromRules(resolveRules());
    expect(fileFromForm({ ...base, retryCap: '0' }).ok).toBe(false);
    expect(fileFromForm({ ...base, retryCap: 'abc' }).ok).toBe(false);
    expect(fileFromForm({ ...base, workerSilentMin: '999' }).ok).toBe(false);
    expect(fileFromForm({ ...base, groups: [{ name: 'a', paths: '  \n', source: 'projeto' }] }).ok).toBe(false);
    expect(fileFromForm({ ...base, groups: [...base.groups, { name: 'TESTES', paths: 'y', source: 'projeto', isNew: true }] }).ok).toBe(false);
    expect(fileFromForm({ ...base, groups: [{ name: 'quadro', paths: 'y', source: 'projeto', isNew: true }] }).ok).toBe(false);
  });

  it('trims lines and ignores blanks', () => {
    const base = formFromRules(resolveRules());
    const r = fileFromForm({ ...base, testCommands: ' npm test \n\n pytest ', groups: [{ name: ' meu ', paths: ' a/** \r\n b ', source: 'projeto', isNew: true }] });
    expect(r.ok && r.file.testCommands).toEqual(['npm test', 'pytest']);
    expect(r.ok && r.file.protected).toEqual([{ name: 'meu', paths: ['a/**', 'b'] }]);
  });
});
