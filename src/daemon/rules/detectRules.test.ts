import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RulesFileSchema } from '../../shared/rules.js';
import { detectFromListing, detectRules } from './detectRules.js';

const testes = (r: ReturnType<typeof detectFromListing>) => r.file.protected?.find((g) => g.name === 'testes')?.paths ?? [];

describe('detectFromListing', () => {
  it('Node: the test script becomes the command, the lockfile picks the runner', () => {
    const pkg = JSON.stringify({ scripts: { test: 'vitest run' } });
    expect(detectFromListing(['package.json'], { packageJson: pkg }).file.testCommands).toEqual(['npm test']);
    expect(detectFromListing(['package.json', 'pnpm-lock.yaml'], { packageJson: pkg }).file.testCommands).toEqual(['pnpm test']);
    expect(detectFromListing(['package.json', 'yarn.lock'], { packageJson: pkg }).file.testCommands).toEqual(['yarn test']);
  });

  it('Node: ignores the npm init placeholder, a missing script and a broken package.json', () => {
    const placeholder = JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } });
    expect(detectFromListing(['package.json'], { packageJson: placeholder }).file.testCommands).toBeUndefined();
    expect(detectFromListing(['package.json'], { packageJson: '{}' }).found).toEqual([]);
    expect(detectFromListing(['package.json'], { packageJson: '{nope' }).found).toEqual([]);
  });

  it('Terraform adds the tftest glob and the command', () => {
    const r = detectFromListing(['infra', 'infra/main.tftest.hcl']);
    expect(testes(r)).toContain('**/*.tftest.hcl');
    expect(r.file.testCommands).toEqual(['terraform test']);
  });

  it('Python: pytest.ini or [tool.pytest in pyproject', () => {
    const a = detectFromListing(['pytest.ini']);
    expect(testes(a)).toEqual(expect.arrayContaining(['**/test_*.py', '**/*_test.py']));
    expect(a.file.testCommands).toEqual(['pytest']);
    expect(detectFromListing(['pyproject.toml'], { pyproject: '[tool.pytest.ini_options]\n' }).file.testCommands).toEqual(['pytest']);
    expect(detectFromListing(['pyproject.toml'], { pyproject: '[project]\n' }).file.testCommands).toBeUndefined();
  });

  it('CI: lists what it found', () => {
    const r = detectFromListing(['.github', '.github/workflows', 'azure-pipelines.yml']);
    expect(r.found.join(' ')).toContain('.github/workflows');
    expect(r.found.join(' ')).toContain('azure-pipelines.yml');
  });

  it('an empty project still yields a valid draft with the default groups', () => {
    const r = detectFromListing([]);
    expect(r.found).toEqual([]);
    expect(RulesFileSchema.safeParse(r.file).success).toBe(true);
    expect(r.file.protected?.map((g) => g.name)).toEqual(['testes', 'ci', 'instrucoes']);
    expect(r.file.testCommands).toBeUndefined();
  });
});

describe('detectRules (disk)', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the root and two levels, skipping node_modules', () => {
    dir = mkdtempSync(join(tmpdir(), 'quadro-detect-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }));
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'x', 'a.tftest.hcl'), '');
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), '');
    const r = detectRules(dir);
    expect(r.file.testCommands).toEqual(['npm test']);
    expect(r.found.join(' ')).toContain('.github/workflows');
    expect(testes(r)).not.toContain('**/*.tftest.hcl');
  });
});
