// Downloads the Node.js runtime shipped inside the installer (resources/node/node.exe) into build/node-cache/.
// This is the ONLY network access of the build; the app itself never downloads anything.
// Steps: fetch <zip> + SHASUMS256.txt (only if not cached) → verify SHA-256 → extract node.exe and LICENSE.
// Usage: node tools/fetch-node.mjs
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
export const cacheDir = join(root, 'build', 'node-cache');

/** Returns the SHA-256 listed for `file` in a SHASUMS256.txt body, or undefined. */
export function parseShasums(text, file) {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === file) return m[1].toLowerCase();
  }
  return undefined;
}

export function sha256File(path) {
  return new Promise((ok, no) => {
    const h = createHash('sha256');
    createReadStream(path).on('error', no).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex')));
  });
}

export async function readNodeVersion() {
  return JSON.parse(await readFile(join(root, 'tools', 'node-version.json'), 'utf8'));
}

/** Directory holding node.exe and LICENSE for the pinned version. */
export const nodeDirFor = (version) => join(cacheDir, version);

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${url} → HTTP ${res.status}`);
  const tmp = `${dest}.part`;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  renameSync(tmp, dest);
}

async function main() {
  const { version, zip } = await readNodeVersion();
  const base = `https://nodejs.org/dist/v${version}`;
  mkdirSync(cacheDir, { recursive: true });

  const zipPath = join(cacheDir, zip);
  const sumsPath = join(cacheDir, `SHASUMS256-v${version}.txt`);
  let downloaded = false;
  if (!existsSync(sumsPath)) { await download(`${base}/SHASUMS256.txt`, sumsPath); downloaded = true; }
  if (!existsSync(zipPath)) { await download(`${base}/${zip}`, zipPath); downloaded = true; }

  const expected = parseShasums(await readFile(sumsPath, 'utf8'), zip);
  if (!expected) throw new Error(`${zip} is not listed in SHASUMS256.txt`);
  const actual = await sha256File(zipPath);
  if (actual !== expected) {
    rmSync(zipPath, { force: true });
    throw new Error(`SHA-256 mismatch for ${zip}: expected ${expected}, got ${actual} (removed the cached zip)`);
  }

  const outDir = nodeDirFor(version);
  if (!existsSync(join(outDir, 'node.exe')) || !existsSync(join(outDir, 'LICENSE'))) {
    mkdirSync(outDir, { recursive: true });
    const inner = zip.replace(/\.zip$/, '');
    // Windows' bsdtar reads zip files; Git's GNU tar (often first in PATH) does not.
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    await run(tar, ['-xf', zipPath, '-C', outDir, '--strip-components=1', `${inner}/node.exe`, `${inner}/LICENSE`], { windowsHide: true });
  }
  console.log(`node ${version}: ${downloaded ? 'downloaded' : 'cached'}, sha256 ok → ${outDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
