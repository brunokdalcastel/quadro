import {
  ConnectorInputSchema,
  CONNECTOR_NAME_RE,
  ENV_NAME_RE,
  type ConnectorInputParsed,
  type ConnectorSource,
  type ParsedServers,
} from '../../shared/connectors.js';
import { secretScan } from '../rules/secretScan.js';

/** Name segments that mark a variable as a secret (`GITHUB_TOKEN`, `API_KEY`, `DB_PASS`...). `PATH` is not one. */
const SECRET_SEGMENTS = new Set(['TOKEN', 'TOKENS', 'KEY', 'KEYS', 'SECRET', 'SECRETS', 'PASSWORD', 'PAT', 'PASS', 'PASSWD', 'APIKEY']);
const SECRET_INSIDE = /TOKEN|SECRET|PASSWORD|APIKEY/i;

/** Whether an env variable should go to the vault: by its name, or because its value looks like a credential. */
export function looksSecret(name: string, value: string): boolean {
  if (name.toUpperCase().split(/[_\-.]/).some((s) => SECRET_SEGMENTS.has(s))) return true;
  if (SECRET_INSIDE.test(name)) return true;
  return value !== '' && secretScan(`${name}=${value}`) !== undefined;
}

/** A connector name from any server key: lowercase, other characters become "-", at most 40. */
export function normalizeName(raw: string): string {
  let n = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+/, '')
    .slice(0, 40)
    .replace(/[-_]+$/, '');
  if (!CONNECTOR_NAME_RE.test(n)) n = 'conector';
  return n;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The `{ name: config }` map inside the pasted text: `{ mcpServers: {...} }`, the map itself or one server. */
function serversOf(json: unknown): Record<string, unknown> | undefined {
  if (!isObj(json)) return undefined;
  for (const k of ['mcpServers', 'mcp_servers', 'servers']) {
    if (isObj(json[k])) return json[k];
  }
  if (typeof json.command === 'string' || typeof json.url === 'string') return { [typeof json.name === 'string' ? json.name : 'conector']: json };
  return json;
}

/** One server entry turned into a connector input, or why it cannot be (never a guess). */
export type ServerConversion =
  | { ok: true; input: ConnectorInputParsed }
  | { ok: false; kind: 'remote' | 'invalid'; reason: string };

/**
 * Converts one `{ command, args, env }` entry (Claude/Codex/Cursor shape) under the connector name `name` (pure).
 * Remote servers (`url`, `type: http|sse`) are reported, not converted. Variables that look secret go to `secrets`.
 */
export function convertServer(name: string, raw: Record<string, unknown>, source: ConnectorSource = 'manual'): ServerConversion {
  const type = typeof raw.type === 'string' ? raw.type.toLowerCase() : undefined;
  if (typeof raw.url === 'string' || type === 'http' || type === 'sse' || type === 'streamable-http') {
    return { ok: false, kind: 'remote', reason: 'servidor remoto (HTTP/SSE) não é suportado nesta versão' };
  }
  if (typeof raw.command !== 'string' || raw.command.trim() === '') return { ok: false, kind: 'invalid', reason: 'sem "command"' };
  const args = Array.isArray(raw.args) ? raw.args : raw.args === undefined ? [] : undefined;
  if (!args || !args.every((a) => typeof a === 'string' || typeof a === 'number')) return { ok: false, kind: 'invalid', reason: '"args" precisa ser uma lista de textos' };

  const env: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  const secretNames: string[] = [];
  for (const [k, value] of Object.entries(isObj(raw.env) ? raw.env : {})) {
    if (!ENV_NAME_RE.test(k) || (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')) {
      return { ok: false, kind: 'invalid', reason: `variável "${k}" inválida` };
    }
    const v = String(value);
    if (looksSecret(k, v)) {
      secretNames.push(k);
      if (v !== '') secrets[k] = v;
    } else env[k] = v;
  }

  const parsed = ConnectorInputSchema.safeParse({
    name,
    description: typeof raw.description === 'string' ? raw.description.slice(0, 200) : '',
    source,
    command: raw.command.trim(),
    args: args.map(String),
    env,
    secretNames,
    ...(typeof raw.cwd === 'string' && raw.cwd.trim() !== '' && { cwd: 'fixed', fixedCwd: raw.cwd.trim() }),
    ...(Object.keys(secrets).length > 0 && { secrets }),
  });
  if (!parsed.success) return { ok: false, kind: 'invalid', reason: parsed.error.issues[0]?.message ?? 'inválido' };
  return { ok: true, input: parsed.data };
}

/** A free connector name for `key`, given the names already taken (adds `-2`, `-3`...). */
export function uniqueName(key: string, taken: ReadonlySet<string>): string {
  const base = normalizeName(key);
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base.slice(0, 36)}-${i}`;
  return name;
}

/**
 * Turns the `mcpServers` JSON of Claude Code, Claude Desktop, Cursor and others into connector inputs (pure).
 * Remote servers (`url`, `type: http|sse`) are reported, not imported. Variables that look secret go to `secrets`.
 */
export function parseMcpServersJson(text: string): ParsedServers {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { items: [], warnings: [`JSON inválido: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const servers = serversOf(json);
  if (!servers) return { items: [], warnings: ['Não achei servidores no JSON (esperava {"mcpServers": {...}}).'] };

  const items: ConnectorInputParsed[] = [];
  const warnings: string[] = [];
  const taken = new Set<string>();
  for (const [key, raw] of Object.entries(servers)) {
    if (!isObj(raw)) {
      warnings.push(`"${key}": não é um servidor (objeto esperado).`);
      continue;
    }
    if (key === 'quadro') {
      warnings.push('"quadro": é o próprio Quadro, ignorado.');
      continue;
    }
    const name = uniqueName(key, taken);
    const conv = convertServer(name, raw);
    if (!conv.ok) {
      warnings.push(`"${key}": ${conv.reason}.`);
      continue;
    }
    if (name !== key) warnings.push(`"${key}" virou "${name}" (nomes: minúsculas, números, - e _).`);
    taken.add(name);
    items.push(conv.input);
  }
  if (items.length === 0 && warnings.length === 0) warnings.push('Nenhum servidor no JSON.');
  return { items, warnings };
}
