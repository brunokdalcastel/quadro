import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorInputParsed, ImportCandidate, ImportOrigin } from '../../shared/connectors.js';
import { convertServer, uniqueName } from './importJson.js';

/**
 * K9: servers the user already configured in Claude Code and Codex, read without ever writing those files.
 * Codex's `config.toml` is read by a small reader of the TOML subset used in `[mcp_servers.*]`; anything
 * outside that subset marks the server "não consegui ler" instead of guessing.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- TOML subset ------------------------------------------------------------

/** A parsed value. `other` is a valid TOML value the reader skips but does not use (dates, multi-line strings…). */
export type TomlValue =
  | { kind: 'str'; v: string }
  | { kind: 'num'; v: number }
  | { kind: 'bool'; v: boolean }
  | { kind: 'arr'; items: TomlValue[] }
  | { kind: 'table'; entries: Record<string, TomlValue> }
  | { kind: 'other'; why: string };

class TomlSyntaxError extends Error {}

/** Raw server data as the Codex config has it, before it becomes a connector. */
export interface CodexServerRaw {
  fields: Record<string, TomlValue>;
  env: Record<string, TomlValue>;
  /** Constructions the reader does not understand: the server is not imported. */
  problems: string[];
}

export interface CodexParse {
  servers: Map<string, CodexServerRaw>;
  /** Set when the file could not be read to the end (servers after that point are missing). */
  error?: string;
}

const BARE_KEY = /[A-Za-z0-9_-]/;

class Reader {
  i = 0;
  line = 1;
  constructor(private readonly s: string) {}

  get done(): boolean {
    return this.i >= this.s.length;
  }
  peek(o = 0): string {
    return this.s[this.i + o] ?? '';
  }
  startsWith(t: string): boolean {
    return this.s.startsWith(t, this.i);
  }
  next(): string {
    const c = this.s[this.i++] ?? '';
    if (c === '\n') this.line++;
    return c;
  }
  fail(msg: string): never {
    throw new TomlSyntaxError(`linha ${this.line}: ${msg}`);
  }
  /** Spaces and tabs only. */
  ws(): void {
    while (this.peek() === ' ' || this.peek() === '\t') this.i++;
  }
  comment(): void {
    if (this.peek() === '#') while (!this.done && this.peek() !== '\n') this.i++;
  }
  /** Spaces, newlines and comments (inside arrays). */
  wsNl(): void {
    for (;;) {
      this.ws();
      this.comment();
      if (this.peek() === '\r' || this.peek() === '\n') this.next();
      else return;
    }
  }
  /** End of a statement: optional comment, then newline or end of file. */
  eol(): void {
    this.ws();
    this.comment();
    if (this.peek() === '\r') this.i++;
    if (this.done) return;
    if (this.peek() !== '\n') this.fail('esperava fim da linha');
    this.next();
  }

  basicString(): string {
    this.next(); // "
    let out = '';
    for (;;) {
      if (this.done || this.peek() === '\n' || this.peek() === '\r') this.fail('texto sem aspas de fechamento');
      const c = this.next();
      if (c === '"') return out;
      if (c !== '\\') {
        out += c;
        continue;
      }
      const e = this.next();
      const simple: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
      if (e in simple) out += simple[e];
      else if (e === 'u' || e === 'U') {
        const len = e === 'u' ? 4 : 8;
        const hex = this.s.slice(this.i, this.i + len);
        if (!/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== len) this.fail('escape \\u inválido');
        this.i += len;
        out += String.fromCodePoint(parseInt(hex, 16));
      } else this.fail(`escape \\${e} inválido`);
    }
  }

  literalString(): string {
    this.next(); // '
    const end = this.s.indexOf("'", this.i);
    const nlAt = this.s.indexOf('\n', this.i);
    if (end < 0 || (nlAt >= 0 && nlAt < end)) this.fail('texto sem aspas de fechamento');
    const v = this.s.slice(this.i, end);
    this.i = end + 1;
    return v;
  }

  /** Multi-line strings are skipped (valid TOML, but not used for a server). */
  skipMultiline(q: '"""' | "'''"): void {
    this.i += 3;
    for (;;) {
      if (this.done) this.fail('texto de várias linhas sem fechamento');
      if (q === '"""' && this.peek() === '\\') {
        this.next();
        this.next();
        continue;
      }
      if (this.startsWith(q)) {
        this.i += 3;
        while (this.peek() === q[0]) this.i++; // up to two quotes may end the content
        return;
      }
      this.next();
    }
  }

  key(): string[] {
    const parts: string[] = [];
    for (;;) {
      this.ws();
      const c = this.peek();
      if (c === '"') parts.push(this.basicString());
      else if (c === "'") parts.push(this.literalString());
      else {
        const start = this.i;
        while (BARE_KEY.test(this.peek())) this.i++;
        if (this.i === start) this.fail('nome de chave inválido');
        parts.push(this.s.slice(start, this.i));
      }
      this.ws();
      if (this.peek() !== '.') return parts;
      this.i++;
    }
  }

  value(): TomlValue {
    const c = this.peek();
    if (this.startsWith('"""') || this.startsWith("'''")) {
      this.skipMultiline(this.startsWith('"""') ? '"""' : "'''");
      return { kind: 'other', why: 'texto de várias linhas' };
    }
    if (c === '"') return { kind: 'str', v: this.basicString() };
    if (c === "'") return { kind: 'str', v: this.literalString() };
    if (c === '[') {
      this.next();
      const items: TomlValue[] = [];
      for (;;) {
        this.wsNl();
        if (this.peek() === ']') {
          this.next();
          return { kind: 'arr', items };
        }
        items.push(this.value());
        this.wsNl();
        if (this.peek() === ',') this.next();
        else if (this.peek() !== ']') this.fail('esperava "," ou "]"');
      }
    }
    if (c === '{') {
      this.next();
      const entries: Record<string, TomlValue> = {};
      let dotted = false;
      this.ws();
      if (this.peek() === '}') {
        this.next();
        return { kind: 'table', entries };
      }
      for (;;) {
        const k = this.key();
        if (this.next() !== '=') this.fail('esperava "="');
        this.ws();
        const v = this.value();
        if (k.length > 1) dotted = true;
        else entries[k[0]!] = v;
        this.ws();
        const sep = this.next();
        if (sep === '}') return dotted ? { kind: 'other', why: 'chave com ponto dentro de tabela' } : { kind: 'table', entries };
        if (sep !== ',') this.fail('esperava "," ou "}"');
        this.ws();
      }
    }
    // Bare scalar: booleans, numbers, dates, inf/nan.
    const start = this.i;
    while (!this.done && !/[\s,\]}#]/.test(this.peek())) this.i++;
    const raw = this.s.slice(start, this.i);
    if (raw === '') this.fail('valor ausente');
    if (raw === 'true' || raw === 'false') return { kind: 'bool', v: raw === 'true' };
    if (/^[+-]?(\d[\d_]*)(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(raw)) return { kind: 'num', v: Number(raw.replace(/_/g, '')) };
    if (/^\d{4}-\d{2}-\d{2}/.test(raw) && this.peek() === ' ' && /^\d{2}:/.test(this.s.slice(this.i + 1, this.i + 4))) {
      // "1979-05-27 07:32:00": the date and the time are separated by a space.
      this.i++;
      while (!this.done && !/[\s,\]}#]/.test(this.peek())) this.i++;
    }
    if (/^[+-]?(inf|nan)$|^0[xob]|^\d{4}-\d{2}-\d{2}|^\d{2}:\d{2}/.test(raw)) return { kind: 'other', why: 'número especial ou data' };
    this.fail(`valor "${raw.slice(0, 20)}" inválido`);
  }
}

/**
 * Reads `[mcp_servers.<name>]`, `[mcp_servers.<name>.env]`, `env = { … }` and the server's own keys from
 * Codex's `config.toml` (pure). Other tables are skipped; `tools` sub-tables (approval settings) are ignored.
 */
export function parseCodexServers(toml: string): CodexParse {
  const servers = new Map<string, CodexServerRaw>();
  const server = (name: string): CodexServerRaw => {
    let s = servers.get(name);
    if (!s) servers.set(name, (s = { fields: {}, env: {}, problems: [] }));
    return s;
  };
  // Where key/value lines go: a server's fields, its env, a problem marker, or nowhere.
  let target: { kind: 'fields' | 'env'; srv: CodexServerRaw } | { kind: 'mcp' } | { kind: 'skip' } | { kind: 'bad'; srv: CodexServerRaw } = { kind: 'skip' };
  const r = new Reader(toml.replace(/^﻿/, ''));
  try {
    for (;;) {
      r.wsNl();
      if (r.done) break;
      if (r.peek() === '[') {
        const isArray = r.peek(1) === '[';
        r.i += isArray ? 2 : 1;
        const path = r.key();
        if (r.next() !== ']' || (isArray && r.next() !== ']')) r.fail('cabeçalho de tabela inválido');
        r.eol();
        if (path[0] !== 'mcp_servers') target = { kind: 'skip' };
        else if (path.length === 1) target = isArray ? { kind: 'skip' } : { kind: 'mcp' };
        else {
          const srv = server(path[1]!);
          const sub = path.slice(2);
          if (isArray) {
            srv.problems.push(`[[${path.join('.')}]]`);
            target = { kind: 'bad', srv };
          } else if (sub.length === 0) target = { kind: 'fields', srv };
          else if (sub.length === 1 && sub[0] === 'env') target = { kind: 'env', srv };
          else if (sub[0] === 'tools') target = { kind: 'skip' };
          else {
            srv.problems.push(`[${path.join('.')}]`);
            target = { kind: 'bad', srv };
          }
        }
        continue;
      }
      const key = r.key();
      if (r.next() !== '=') r.fail('esperava "="');
      r.ws();
      const value = r.value();
      r.eol();
      if (target.kind === 'mcp') {
        // `[mcp_servers]` followed by `name = { command = "…" }`.
        const srv = server(key[0]!);
        if (key.length === 1 && value.kind === 'table') Object.assign(srv.fields, value.entries);
        else srv.problems.push(`mcp_servers.${key.join('.')}`);
      } else if (target.kind === 'fields' || target.kind === 'env') {
        if (key.length !== 1) target.srv.problems.push(`chave com ponto "${key.join('.')}"`);
        else target.srv[target.kind][key[0]!] = value;
      }
    }
    return { servers };
  } catch (e) {
    if (!(e instanceof TomlSyntaxError)) throw e;
    if (target.kind === 'fields' || target.kind === 'env' || target.kind === 'bad') target.srv.problems.push('o arquivo tem um erro nesta parte');
    return { servers, error: e.message };
  }
}

const plain = (v: TomlValue | undefined): unknown => {
  if (v === undefined) return undefined;
  switch (v.kind) {
    case 'str':
    case 'num':
    case 'bool':
      return v.v;
    case 'arr':
      return v.items.map(plain);
    case 'table':
      return Object.fromEntries(Object.entries(v.entries).map(([k, x]) => [k, plain(x)]));
    default:
      return undefined;
  }
};

/** Keys of a Codex server that the Quadro uses; a value it cannot read in one of them means "não consegui ler". */
const USED_KEYS = ['command', 'args', 'env', 'cwd', 'url', 'enabled'];
const KNOWN_ERR = (s: string): string => `usa algo que não sei ler: ${s}`;

/** One Codex server as the `{ command, args, env, cwd, url }` shape of {@link convertServer}, or why not. */
export function codexServerShape(raw: CodexServerRaw): { ok: true; shape: Record<string, unknown>; enabled: boolean; envVars: string[] } | { ok: false; reason: string } {
  if (raw.problems.length > 0) return { ok: false, reason: KNOWN_ERR(raw.problems.join(', ')) };
  for (const k of USED_KEYS) {
    const v = raw.fields[k];
    if (v?.kind === 'other') return { ok: false, reason: KNOWN_ERR(`${k} (${v.why})`) };
  }
  const shape: Record<string, unknown> = {};
  for (const k of ['command', 'args', 'cwd', 'url']) if (raw.fields[k] !== undefined) shape[k] = plain(raw.fields[k]);
  const tomlEnv: Record<string, TomlValue> = {};
  const inlineEnv = raw.fields['env'];
  if (inlineEnv !== undefined) {
    if (inlineEnv.kind !== 'table') return { ok: false, reason: KNOWN_ERR('env que não é tabela') };
    Object.assign(tomlEnv, inlineEnv.entries);
  }
  Object.assign(tomlEnv, raw.env);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(tomlEnv)) {
    if (v.kind !== 'str') return { ok: false, reason: KNOWN_ERR(`variável ${k} que não é texto`) };
    env[k] = v.v;
  }
  shape['env'] = env;
  const enabled = raw.fields['enabled'];
  const envVars = raw.fields['env_vars'];
  return {
    ok: true,
    shape,
    enabled: !(enabled?.kind === 'bool' && !enabled.v),
    envVars: envVars?.kind === 'arr' ? envVars.items.flatMap((x) => (x.kind === 'str' ? [x.v] : [])) : [],
  };
}

// ---- Claude Code ------------------------------------------------------------

/** `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json` when Claude Code is pointed elsewhere. */
export function claudeConfigPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(env['CLAUDE_CONFIG_DIR'] || home, '.claude.json');
}

/** Same folder, written the way `.claude.json` keys write it (forward slashes, any case, no trailing slash). */
export function sameDir(a: string, b: string): boolean {
  const n = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return n(a) === n(b);
}

/** The user's servers and the active project's servers in `.claude.json` (pure). */
export function readClaudeServers(json: string, projectDir?: string): { user: Record<string, unknown>; project: Record<string, unknown>; warning?: string } {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { user: {}, project: {}, warning: 'o arquivo do Claude Code (.claude.json) não é um JSON válido' };
  }
  if (!isObj(data)) return { user: {}, project: {}, warning: 'o arquivo do Claude Code (.claude.json) não tem o formato esperado' };
  const user = isObj(data.mcpServers) ? data.mcpServers : {};
  let project: Record<string, unknown> = {};
  if (projectDir !== undefined && isObj(data.projects)) {
    for (const [dir, p] of Object.entries(data.projects)) {
      if (sameDir(dir, projectDir) && isObj(p) && isObj(p.mcpServers)) project = { ...project, ...p.mcpServers };
    }
  }
  return { user, project };
}

// ---- scan -------------------------------------------------------------------

export interface ScanSources {
  /** Text of `.claude.json`, undefined when the file does not exist. */
  claudeJson?: string;
  /** Text of Codex's `config.toml`, undefined when the file does not exist. */
  codexToml?: string;
  projectDir?: string;
  /** The catalog: names in use and command+args already added. */
  catalog: readonly { name: string; command: string; args: string[] }[];
}

/** A candidate with its full input, secrets included: stays on the daemon (the screen gets {@link toView}). */
export interface ScanItem {
  candidate: ImportCandidate;
  input?: ConnectorInputParsed;
}

const sameRun = (a: { command: string; args: string[] }, b: { command: string; args: string[] }): boolean =>
  a.command.trim().toLowerCase() === b.command.trim().toLowerCase() && JSON.stringify(a.args) === JSON.stringify(b.args);

/** Every server found in both CLIs, each converted or with the reason it cannot be (pure). */
export function scanImports(src: ScanSources): { items: ScanItem[]; warnings: string[] } {
  const warnings: string[] = [];
  const taken = new Set(src.catalog.map((c) => c.name));
  const items: ScanItem[] = [];

  const add = (origin: ImportOrigin, serverName: string, raw: Record<string, unknown> | undefined, extra: { enabled?: boolean; envVars?: string[]; reason?: string } = {}): void => {
    if (serverName === 'quadro') return;
    const key = `${origin}:${serverName}`;
    const base = { key, origin, serverName, warnings: [] as string[] };
    if (!raw) {
      items.push({ candidate: { ...base, status: 'unreadable', reason: extra.reason ?? 'não consegui ler' } });
      return;
    }
    const name = uniqueName(serverName, taken);
    const conv = convertServer(name, raw, origin === 'codex' ? 'codex' : 'claude');
    if (!conv.ok) {
      items.push({ candidate: { ...base, status: conv.kind === 'remote' ? 'remote' : 'unreadable', reason: conv.reason } });
      return;
    }
    taken.add(name);
    const input = conv.input;
    if (name !== serverName) base.warnings.push(`vira "${name}" (nomes: minúsculas, números, - e _)`);
    if (extra.envVars && extra.envVars.length > 0) {
      base.warnings.push(`no Codex herda do ambiente ${extra.envVars.join(', ')}; o Quadro não repassa o ambiente, adicione à mão se precisar`);
    }
    const missing = input.secretNames.filter((n) => !(input.secrets && n in input.secrets));
    if (missing.length > 0) base.warnings.push(`segredo sem valor: ${missing.join(', ')} (preencha depois em Editar)`);
    const dup = src.catalog.find((c) => sameRun(c, input));
    items.push({
      input,
      candidate: {
        ...base,
        status: 'ok',
        preview: {
          name,
          command: input.command,
          args: input.args,
          env: input.env,
          secretNames: input.secretNames,
          ...(input.fixedCwd !== undefined && { fixedCwd: input.fixedCwd }),
        },
        ...(dup && { alreadyAdded: dup.name }),
        ...(extra.enabled === false && { disabledThere: true }),
      },
    });
  };

  if (src.claudeJson !== undefined) {
    const claude = readClaudeServers(src.claudeJson, src.projectDir);
    if (claude.warning) warnings.push(claude.warning);
    for (const [n, raw] of Object.entries(claude.user)) add('claude-user', n, isObj(raw) ? raw : undefined, { reason: 'não é um objeto' });
    for (const [n, raw] of Object.entries(claude.project)) add('claude-project', n, isObj(raw) ? raw : undefined, { reason: 'não é um objeto' });
  }
  if (src.codexToml !== undefined) {
    const codex = parseCodexServers(src.codexToml);
    if (codex.error) warnings.push(`config.toml do Codex: parei de ler (${codex.error}); servidores depois desse ponto não aparecem`);
    for (const [n, raw] of codex.servers) {
      const shape = codexServerShape(raw);
      if (shape.ok) add('codex', n, shape.shape, { enabled: shape.enabled, envVars: shape.envVars });
      else add('codex', n, undefined, { reason: shape.reason });
    }
  }
  return { items, warnings };
}
