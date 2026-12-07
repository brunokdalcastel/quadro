// Builds build/node-stage/ with the final layout of resources/node/ (copied as-is by electron-builder) and
// writes out/main/node-manifest.json with the SHA-256 of every staged file. The manifest is generated from the
// same folder electron-builder copies, so both match by construction; out/main/ goes into app.asar, whose
// integrity the Electron fuse already validates, so the manifest cannot be swapped without breaking the asar.
// Requires: npm run build and node tools/fetch-node.mjs. Usage: node tools/stage-node.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodeDirFor, readNodeVersion, sha256File } from './fetch-node.mjs';

const root = resolve(import.meta.dirname, '..');
export const stageDir = join(root, 'build', 'node-stage');

const toPosix = (p) => p.split(sep).join('/');

/** Which files of node_modules/node-pty ship (path relative to the package, `/` separators). */
export function nodePtyFilter(relPath) {
  const p = relPath.replace(/\\/g, '/');
  if (/\.(pdb|map)$/i.test(p) || /\.test\.js$/i.test(p)) return false;
  return p === 'package.json' || p.startsWith('lib/') || p.startsWith('build/Release/') || p.startsWith('prebuilds/win32-x64/');
}

/** Lists every file under `dir`, relative, with `/` separators, sorted. */
export function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(toPosix(relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort();
}

/** { version: 1, node, files: { "<rel/path>": "<sha256>" } } for everything under `dir`. */
export async function buildManifest(dir, nodeVersion) {
  const files = {};
  for (const rel of listFiles(dir)) files[rel] = await sha256File(join(dir, rel));
  return { version: 1, node: nodeVersion, files };
}

async function main() {
  const { version } = await readNodeVersion();
  const nodeDir = nodeDirFor(version);
  for (const need of [join(nodeDir, 'node.exe'), join(nodeDir, 'LICENSE'), join(root, 'out', 'daemon'), join(root, 'out', 'mcp'), join(root, 'out', 'main')]) {
    if (!existsSync(need)) throw new Error(`missing ${need}: run npm run build and node tools/fetch-node.mjs first`);
  }

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  for (const d of ['daemon', 'mcp', 'assets']) {
    if (existsSync(join(root, 'out', d))) cpSync(join(root, 'out', d), join(stageDir, d), { recursive: true });
  }
  const ptySrc = join(root, 'node_modules', 'node-pty');
  for (const rel of listFiles(ptySrc).filter(nodePtyFilter)) {
    const dest = join(stageDir, 'node_modules', 'node-pty', rel);
    mkdirSync(join(dest, '..'), { recursive: true });
    cpSync(join(ptySrc, rel), dest);
  }
  cpSync(join(nodeDir, 'node.exe'), join(stageDir, 'node.exe'));
  cpSync(join(nodeDir, 'LICENSE'), join(stageDir, 'LICENSE'));

  const manifest = await buildManifest(stageDir, version);
  writeFileSync(join(root, 'out', 'main', 'node-manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(`staged ${Object.keys(manifest.files).length} files (node ${version}) → ${stageDir}; manifest → out/main/node-manifest.json`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
