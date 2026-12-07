import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

/** Written by tools/stage-node.mjs into out/main (inside app.asar). */
export interface NodeManifest {
  version: 1;
  node: string;
  files: Record<string, string>;
}

export type VerifyResult = { ok: true } | { ok: false; mismatched: string[]; missing: string[]; extra: string[] };

const PARALLEL = 4;

function sha256File(path: string): Promise<string> {
  return new Promise((ok, no) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('error', no)
      .on('data', (d) => h.update(d))
      .on('end', () => ok(h.digest('hex')));
  });
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}

/** Compares resources/node against the manifest: changed, missing and extra files all fail. */
export async function verifyNodeDir(dir: string, manifest: NodeManifest): Promise<VerifyResult> {
  let present: string[];
  try {
    present = await listFiles(dir);
  } catch {
    present = [];
  }
  const presentSet = new Set(present);
  const expected = Object.keys(manifest.files).sort();
  const missing = expected.filter((f) => !presentSet.has(f));
  const extra = present.filter((f) => !Object.hasOwn(manifest.files, f));
  const toHash = expected.filter((f) => presentSet.has(f));
  const mismatched: string[] = [];

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < toHash.length) {
      const rel = toHash[next++]!;
      try {
        if ((await sha256File(join(dir, ...rel.split('/')))) !== manifest.files[rel]) mismatched.push(rel);
      } catch {
        missing.push(rel);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, toHash.length) }, worker));

  if (mismatched.length === 0 && missing.length === 0 && extra.length === 0) return { ok: true };
  return { ok: false, mismatched: mismatched.sort(), missing: missing.sort(), extra };
}

/** Reads node-manifest.json next to the bundled main process. */
export async function loadManifest(dir: string = import.meta.dirname): Promise<NodeManifest> {
  const m = JSON.parse(await readFile(join(dir, 'node-manifest.json'), 'utf8')) as NodeManifest;
  if (m.version !== 1 || typeof m.files !== 'object' || m.files === null) throw new Error('invalid node-manifest.json');
  return m;
}
