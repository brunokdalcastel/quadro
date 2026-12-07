// Pure helpers for the GitHub release JSON printed by `gh release view --json ...` (no electron imports).
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const UPDATE_REPO = 'brunokdalcastel/quadro';
export const SETUP_ASSET = 'Quadro-Setup.exe';
export const RELEASE_FIELDS = 'tagName,name,publishedAt,body,isPrerelease,assets';

export interface ReleaseAsset {
  name: string;
  /** Lowercase SHA-256 hex from the asset's `digest` (`sha256:<hex>`), when GitHub reports one. */
  sha256?: string;
  size?: number;
}

export interface ReleaseInfo {
  tag: string;
  /** Tag without the leading `v`. */
  version: string;
  name: string;
  publishedAt: string;
  body: string;
  prerelease: boolean;
  /** The installer asset (`Quadro-Setup.exe`), if the release has one. */
  asset?: ReleaseAsset;
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
  pre: string | undefined;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(v: string): Semver | undefined {
  const m = SEMVER.exec(v.trim());
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] };
}

/** Numeric comparison of major.minor.patch (prerelease tags are not ranked; callers skip them). */
export function compareVersions(a: string, b: string): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) throw new Error(`invalid version: ${x ? b : a}`);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch;
}

/** True when `rel` is a stable release newer than `current`. */
export function isNewerRelease(current: string, rel: ReleaseInfo): boolean {
  if (rel.prerelease) return false;
  const v = parseSemver(rel.version);
  if (!v || v.pre !== undefined) return false;
  return compareVersions(rel.version, current) > 0;
}

/** `sha256:<64 hex>` → lowercase hex; anything else → undefined. */
export function parseDigest(digest: unknown): string | undefined {
  if (typeof digest !== 'string') return undefined;
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim());
  return m?.[1]?.toLowerCase();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseRelease(raw: unknown): ReleaseInfo {
  const r = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || typeof r['tagName'] !== 'string' || r['tagName'] === '') throw new Error('release JSON without tagName');
  const tag = r['tagName'];
  const assets = Array.isArray(r['assets']) ? (r['assets'] as Record<string, unknown>[]) : [];
  const a = assets.find((x) => x && x['name'] === SETUP_ASSET);
  let asset: ReleaseAsset | undefined;
  if (a) {
    const sha256 = parseDigest(a['digest']);
    asset = { name: SETUP_ASSET, ...(sha256 && { sha256 }), ...(typeof a['size'] === 'number' && { size: a['size'] }) };
  }
  return {
    tag,
    version: tag.replace(/^v/, ''),
    name: str(r['name']) || tag,
    publishedAt: str(r['publishedAt']),
    body: str(r['body']),
    prerelease: r['isPrerelease'] === true,
    ...(asset && { asset }),
  };
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

export async function fileMatchesDigest(path: string, sha256: string): Promise<boolean> {
  return (await sha256File(path)) === sha256.toLowerCase();
}
