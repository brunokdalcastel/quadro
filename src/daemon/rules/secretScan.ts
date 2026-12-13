/** Secrets in a prompt (0.10, G7). Pure: says what kind of secret a text carries, never the secret itself. */

export type SecretKind = 'private_key' | 'aws_key' | 'github_token' | 'azure_key' | 'api_key' | 'jwt' | 'password';

export interface SecretHit {
  kind: SecretKind;
  /** Portuguese name of the kind, for the user. */
  label: string;
  /** The first 4 characters of the value (RNF4: never more). */
  preview: string;
}

const LABEL: Record<SecretKind, string> = {
  private_key: 'chave privada',
  aws_key: 'chave de acesso da AWS',
  github_token: 'token do GitHub',
  azure_key: 'chave do Azure',
  api_key: 'chave de API (sk-)',
  jwt: 'token JWT',
  password: 'senha',
};

/** `value` = the capture group holding the secret (default: the whole match). */
const PATTERNS: { kind: SecretKind; re: RegExp; value?: number }[] = [
  { kind: 'private_key', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/ },
  { kind: 'aws_key', re: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/, value: 1 },
  { kind: 'github_token', re: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/, value: 1 },
  { kind: 'azure_key', re: /\b(?:AccountKey|SharedAccessSignature|SharedAccessKey)=([^\s;"']{8,})/i, value: 1 },
  { kind: 'api_key', re: /(?<![A-Za-z0-9])(sk-[A-Za-z0-9_-]{20,})/, value: 1 },
  { kind: 'jwt', re: /\b(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/, value: 1 },
  { kind: 'password', re: /\b(?:password|passwd|senha|pwd)\s*[:=]\s*["']?([^\s"']{6,})/gi, value: 1 },
];

/** A value that only points to a secret kept elsewhere (env var, placeholder), not the secret itself. */
function isPlaceholder(v: string): boolean {
  return (
    /^[$%<{[(]/.test(v) ||
    /^(?:process\.env|os\.environ|env\.|getenv|secrets?\.|vault\.|\*{3,}|x{4,}|\.{3})/i.test(v) ||
    /^(?:your|seu|sua|minha|my|example|exemplo|changeme|placeholder|redacted|null|undefined|none)/i.test(v)
  );
}

/** The first secret found in `text`, if any. */
export function secretScan(text: string): SecretHit | undefined {
  for (const p of PATTERNS) {
    const re = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : `${p.re.flags}g`);
    for (const m of text.matchAll(re)) {
      const value = p.value !== undefined ? (m[p.value] ?? '') : m[0];
      if (p.kind === 'password' && isPlaceholder(value)) continue;
      const preview = p.kind === 'private_key' ? '----' : value.slice(0, 4);
      return { kind: p.kind, label: LABEL[p.kind], preview };
    }
  }
  return undefined;
}
