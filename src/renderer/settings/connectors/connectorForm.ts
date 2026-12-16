import {
  ConnectorInputSchema,
  DEFAULT_CALL_TIMEOUT_SEC,
  DEFAULT_IDLE_MINUTES,
  type ConnectorInputParsed,
  type ConnectorListItem,
  type ConnectorSource,
} from '../../../shared/connectors.js';

/** The editable form of a connector: plain strings the inputs hold, converted to/from `ConnectorInput` (pure). */

export interface EnvRow {
  name: string;
  /** For a secret already in the vault, empty means "keep the stored value". */
  value: string;
  secret: boolean;
  /** The vault already holds a value for this name (shown as "definido"). */
  isSet: boolean;
}

export interface ConnectorForm {
  name: string;
  description: string;
  command: string;
  /** One argument per line. */
  args: string;
  env: EnvRow[];
  cwd: 'project' | 'fixed';
  fixedCwd: string;
  sharing: 'project' | 'pane';
  enabled: boolean;
  idleMinutes: string;
  callTimeoutSec: string;
  source: ConnectorSource;
  registryName?: string;
  version?: string;
  /** Names that were secrets in the vault when the form opened (to delete the ones removed). */
  storedSecrets: string[];
}

export function emptyForm(): ConnectorForm {
  return {
    name: '',
    description: '',
    command: '',
    args: '',
    env: [],
    cwd: 'project',
    fixedCwd: '',
    sharing: 'project',
    enabled: true,
    idleMinutes: String(DEFAULT_IDLE_MINUTES),
    callTimeoutSec: String(DEFAULT_CALL_TIMEOUT_SEC),
    source: 'manual',
    storedSecrets: [],
  };
}

/** The form of a stored connector. */
export function formFromConnector(c: ConnectorListItem): ConnectorForm {
  return {
    name: c.name,
    description: c.description,
    command: c.command,
    args: c.args.join('\n'),
    env: [
      ...Object.entries(c.env).map(([name, value]) => ({ name, value, secret: false, isSet: false })),
      ...c.secretNames.map((name) => ({ name, value: '', secret: true, isSet: c.secretsSet.includes(name) })),
    ],
    cwd: c.cwd,
    fixedCwd: c.fixedCwd ?? '',
    sharing: c.sharing,
    enabled: c.enabled,
    idleMinutes: String(c.idleMinutes),
    callTimeoutSec: String(c.callTimeoutSec),
    source: c.source,
    ...(c.registryName !== undefined && { registryName: c.registryName }),
    ...(c.version !== undefined && { version: c.version }),
    storedSecrets: [...c.secretsSet],
  };
}

/** The form of a pasted/imported server (its secrets come filled in, not stored yet). */
export function formFromInput(i: ConnectorInputParsed): ConnectorForm {
  return {
    ...emptyForm(),
    name: i.name,
    description: i.description,
    command: i.command,
    args: i.args.join('\n'),
    env: [
      ...Object.entries(i.env).map(([name, value]) => ({ name, value, secret: false, isSet: false })),
      ...i.secretNames.map((name) => ({ name, value: i.secrets?.[name] ?? '', secret: true, isSet: false })),
    ],
    cwd: i.cwd,
    fixedCwd: i.fixedCwd ?? '',
    sharing: i.sharing,
    enabled: i.enabled,
    idleMinutes: String(i.idleMinutes),
    callTimeoutSec: String(i.callTimeoutSec),
    source: i.source,
    ...(i.registryName !== undefined && { registryName: i.registryName }),
    ...(i.version !== undefined && { version: i.version }),
  };
}

const argLines = (s: string): string[] =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** Quotes one argument the way a Windows command line shows it. */
const quote = (a: string): string => (a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

/** The exact command the Quadro will run (secret values never appear: they go by environment). */
export function commandPreview(f: Pick<ConnectorForm, 'command' | 'args'>): string {
  return [f.command.trim(), ...argLines(f.args)].filter((p) => p !== '').map(quote).join(' ');
}

export type FormResult = { ok: true; input: ConnectorInputParsed } | { ok: false; error: string };

const FIELD_LABEL: Record<string, string> = {
  name: 'Nome: 1 a 40 letras minúsculas, números, "-" ou "_", começando por letra ou número',
  description: 'Descrição: no máximo 200 caracteres',
  command: 'Informe o comando',
  idleMinutes: 'Desligar após: inteiro de 1 a 60 minutos',
  callTimeoutSec: 'Tempo máximo de uma chamada: inteiro de 10 a 600 segundos',
  fixedCwd: 'Informe a pasta fixa',
};

/** Validates the form with the same schema the daemon uses and builds what `connectors.save` takes. */
export function inputFromForm(f: ConnectorForm): FormResult {
  const int = (s: string): number => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);
  const env: Record<string, string> = {};
  const secretNames: string[] = [];
  const secrets: Record<string, string | null> = {};
  const seen = new Set<string>();
  for (const row of f.env) {
    const name = row.name.trim();
    if (name === '' && row.value === '') continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return { ok: false, error: `Variável "${name}" inválida: letras, números e _, sem começar por número` };
    if (seen.has(name)) return { ok: false, error: `A variável "${name}" aparece duas vezes` };
    seen.add(name);
    if (!row.secret) {
      env[name] = row.value;
      continue;
    }
    secretNames.push(name);
    if (row.value !== '') secrets[name] = row.value;
    else if (!row.isSet) return { ok: false, error: `Defina o valor do segredo "${name}"` };
  }
  // Secrets removed from the form (or turned into plain variables) leave the vault.
  for (const name of f.storedSecrets) if (!secretNames.includes(name)) secrets[name] = null;

  const candidate = {
    name: f.name.trim(),
    description: f.description.trim(),
    source: f.source,
    ...(f.registryName !== undefined && { registryName: f.registryName }),
    ...(f.version !== undefined && { version: f.version }),
    command: f.command.trim(),
    args: argLines(f.args),
    env,
    secretNames,
    cwd: f.cwd,
    ...(f.cwd === 'fixed' && f.fixedCwd.trim() !== '' && { fixedCwd: f.fixedCwd.trim() }),
    sharing: f.sharing,
    enabled: f.enabled,
    idleMinutes: int(f.idleMinutes),
    callTimeoutSec: int(f.callTimeoutSec),
    ...(Object.keys(secrets).length > 0 && { secrets }),
  };
  const r = ConnectorInputSchema.safeParse(candidate);
  if (r.success) return { ok: true, input: r.data };
  const issue = r.error.issues[0];
  const field = issue?.path[0];
  return { ok: false, error: (typeof field === 'string' ? FIELD_LABEL[field] : undefined) ?? issue?.message ?? 'Conector inválido' };
}

/** The program a missing runtime warning talks about (`npx` → Node.js, `uvx` → uv, `docker` → Docker). */
export function runtimeHint(command: string): string | undefined {
  const c = command.trim().toLowerCase().replace(/\.(cmd|exe|bat)$/, '');
  if (c === 'npx' || c === 'node' || c === 'npm') return 'Node.js (nodejs.org)';
  if (c === 'uvx' || c === 'uv') return 'uv (docs.astral.sh/uv)';
  if (c === 'docker') return 'Docker Desktop';
  if (c === 'python' || c === 'python3' || c === 'py') return 'Python';
  return undefined;
}
