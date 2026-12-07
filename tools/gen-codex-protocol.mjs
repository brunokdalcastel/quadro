// Regenerates src/daemon/harnesses/codex/protocol from the installed `codex` and rewrites the relative
// imports with explicit `.js` extensions (required by NodeNext). Usage: node tools/gen-codex-protocol.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const out = resolve('src/daemon/harnesses/codex/protocol');
const exe = process.argv[2] ?? 'codex';
const version = execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim();

rmSync(out, { recursive: true, force: true });
execFileSync(exe, ['app-server', 'generate-ts', '--out', out], { stdio: 'inherit' });

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.ts')) fix(p);
  }
}

function fix(file) {
  const src = readFileSync(file, 'utf8');
  const next = src.replace(/(from\s+")(\.{1,2}\/[^"]+)(")/g, (_m, a, spec, c) => {
    if (spec.endsWith('.js')) return `${a}${spec}${c}`;
    const target = resolve(dirname(file), spec);
    const resolved = existsSync(`${target}.ts`) ? `${spec}.js` : `${spec}/index.js`;
    return `${a}${resolved}${c}`;
  });
  if (next !== src) writeFileSync(file, next);
}

walk(out);
writeFileSync(
  join(out, 'VERSION'),
  `${version}\ngenerated with: codex app-server generate-ts, then tools/gen-codex-protocol.mjs (adds .js to relative imports)\n`,
);
console.log(`generated protocol for ${version}`);
