import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultGroups, RulesFileSchema, type ProtectedGroup, type RulesFile } from '../../shared/rules.js';

/** Suggested rules from what the project folder shows. No network; reads the root and up to 2 levels. */

export interface DetectResult {
  file: RulesFile;
  /** What was found, one short line each (shown next to the draft). */
  found: string[];
}

export interface DetectInputs {
  /** Contents of the root `package.json`, when present. */
  packageJson?: string;
  /** Contents of the root `pyproject.toml`, when present. */
  pyproject?: string;
}

const MAX_ENTRIES = 2000;
const MAX_DEPTH = 2;
const SKIP = new Set(['node_modules', '.git', '.quadro-worktrees']);
const MAX_FILE_BYTES = 256 * 1024;

function testScript(packageJson: string | undefined): boolean {
  if (packageJson === undefined) return false;
  try {
    const scripts = (JSON.parse(packageJson) as { scripts?: Record<string, unknown> }).scripts;
    const t = scripts?.['test'];
    // `npm init` writes a placeholder that only fails.
    return typeof t === 'string' && t.trim() !== '' && !/no test specified/i.test(t);
  } catch {
    return false;
  }
}

/** Pure: `entries` are project-relative paths with `/` (files and folders, up to 2 levels). */
export function detectFromListing(entries: readonly string[], inputs: DetectInputs = {}): DetectResult {
  const has = (name: string): boolean => entries.includes(name);
  const found: string[] = [];
  const commands: string[] = [];
  const groups: ProtectedGroup[] = defaultGroups();
  const testes = groups.find((g) => g.name === 'testes');
  const addTestPaths = (...paths: string[]): void => {
    if (!testes) return;
    for (const p of paths) if (!testes.paths.includes(p)) testes.paths.push(p);
  };

  if (testScript(inputs.packageJson)) {
    const runner = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
    commands.push(`${runner} test`);
    found.push(`package.json: script "test" (${runner} test)`);
  }
  if (entries.some((e) => e.endsWith('.tftest.hcl'))) {
    addTestPaths('**/*.tftest.hcl');
    commands.push('terraform test');
    found.push('Terraform: arquivos *.tftest.hcl');
  }
  if (has('pytest.ini') || inputs.pyproject?.includes('[tool.pytest')) {
    addTestPaths('**/test_*.py', '**/*_test.py');
    commands.push('pytest');
    found.push('Python: pytest');
  }
  const ci: string[] = [];
  if (entries.some((e) => e === '.github/workflows' || e.startsWith('.github/workflows/'))) ci.push('.github/workflows');
  if (has('azure-pipelines.yml')) ci.push('azure-pipelines.yml');
  if (ci.length > 0) found.push(`Pipelines de CI: ${ci.join(', ')}`);

  const file: RulesFile = { version: 1, protected: groups, ...(commands.length > 0 && { testCommands: commands }) };
  return { file: RulesFileSchema.parse(file), found };
}

/** Project-relative entries to depth 2 (folders and files), skipping dependency/work folders, at most 2000. */
export function listProject(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string, depth: number): void => {
    let names: import('node:fs').Dirent[];
    try {
      names = readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (out.length >= MAX_ENTRIES) return;
      if (SKIP.has(d.name)) continue;
      const path = rel === '' ? d.name : `${rel}/${d.name}`;
      out.push(path);
      if (d.isDirectory() && depth < MAX_DEPTH) walk(path, depth + 1);
    }
  };
  walk('', 1);
  return out;
}

function readSmall(path: string): string | undefined {
  try {
    const buf = readFileSync(path);
    return buf.length > MAX_FILE_BYTES ? undefined : buf.toString('utf8');
  } catch {
    return undefined;
  }
}

export function detectRules(projectPath: string): DetectResult {
  const entries = listProject(projectPath);
  const inputs: DetectInputs = {};
  if (entries.includes('package.json')) {
    const v = readSmall(join(projectPath, 'package.json'));
    if (v !== undefined) inputs.packageJson = v;
  }
  if (entries.includes('pyproject.toml')) {
    const v = readSmall(join(projectPath, 'pyproject.toml'));
    if (v !== undefined) inputs.pyproject = v;
  }
  return detectFromListing(entries, inputs);
}
