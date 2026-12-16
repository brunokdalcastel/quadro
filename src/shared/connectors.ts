import { z } from 'zod';

/** Connectors (0.11): MCP servers the user registers once and every agent reaches through the `quadro` gateway. */

export const CONNECTOR_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const CONNECTOR_DESCRIPTION_MAX = 200;
export const DEFAULT_IDLE_MINUTES = 5;
export const DEFAULT_CALL_TIMEOUT_SEC = 120;
/** One line per tool in `describe_connector` without `tool`. */
export const TOOL_SUMMARY_LINE_MAX = 120;

export const ConnectorNameSchema = z.string().regex(CONNECTOR_NAME_RE, 'use 1–40 lowercase letters, digits, "-" or "_", starting with a letter or digit');
const EnvNameSchema = z.string().regex(ENV_NAME_RE);

export const ToolPolicyValueSchema = z.enum(['allow', 'ask', 'block']);
export type ToolPolicyValue = z.infer<typeof ToolPolicyValueSchema>;

/** `explicit` = the user picked it; defaults that came from the server's annotations are not explicit. */
export const ToolPolicySchema = z.object({ policy: ToolPolicyValueSchema, explicit: z.boolean() });
export type ToolPolicy = z.infer<typeof ToolPolicySchema>;

export const ToolAnnotationsSchema = z
  .object({
    title: z.string().optional(),
    readOnlyHint: z.boolean().optional(),
    destructiveHint: z.boolean().optional(),
    idempotentHint: z.boolean().optional(),
    openWorldHint: z.boolean().optional(),
  })
  .loose();
export type ToolAnnotations = z.infer<typeof ToolAnnotationsSchema>;

export const ToolInfoSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: ToolAnnotationsSchema.optional(),
});
export type ToolInfo = z.infer<typeof ToolInfoSchema>;

export const ConnectorSourceSchema = z.enum(['registry', 'manual', 'claude', 'codex']);
export type ConnectorSource = z.infer<typeof ConnectorSourceSchema>;

/** Fields the user edits (shared by the stored connector and the UI input). */
const editable = {
  name: ConnectorNameSchema,
  description: z.string().max(CONNECTOR_DESCRIPTION_MAX).default(''),
  source: ConnectorSourceSchema.default('manual'),
  registryName: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  command: z.string().trim().min(1),
  args: z.array(z.string()).default([]),
  /** Plain (non-secret) variables. Secret values never live here. */
  env: z.record(EnvNameSchema, z.string()).default({}),
  /** Names of the variables whose values are in the vault. */
  secretNames: z.array(EnvNameSchema).default([]),
  cwd: z.enum(['project', 'fixed']).default('project'),
  fixedCwd: z.string().min(1).optional(),
  sharing: z.enum(['project', 'pane']).default('project'),
  enabled: z.boolean().default(true),
  idleMinutes: z.number().int().min(1).max(60).default(DEFAULT_IDLE_MINUTES),
  callTimeoutSec: z.number().int().min(10).max(600).default(DEFAULT_CALL_TIMEOUT_SEC),
};

function checkShape(c: { cwd: string; fixedCwd?: string | undefined; env: Record<string, string>; secretNames: string[] }, ctx: z.RefinementCtx): void {
  if (c.cwd === 'fixed' && !c.fixedCwd) ctx.addIssue({ code: 'custom', path: ['fixedCwd'], message: 'a fixed folder is required' });
  if (new Set(c.secretNames).size !== c.secretNames.length) ctx.addIssue({ code: 'custom', path: ['secretNames'], message: 'duplicate secret name' });
  for (const s of c.secretNames) {
    if (s in c.env) ctx.addIssue({ code: 'custom', path: ['env', s], message: `"${s}" is a secret; it cannot also be a plain variable` });
  }
}

export const ConnectorSchema = z
  .object({
    id: z.string().min(1),
    ...editable,
    toolPolicies: z.record(z.string(), ToolPolicySchema).default({}),
    toolsCache: z.array(ToolInfoSchema).optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .superRefine(checkShape);
export type Connector = z.infer<typeof ConnectorSchema>;

/**
 * What the UI sends to save a connector. `secrets` changes vault entries only:
 * a string sets the value, `null` deletes it, a missing name keeps it.
 */
export const ConnectorInputSchema = z
  .object({
    ...editable,
    secrets: z.record(EnvNameSchema, z.string().min(1).nullable()).optional(),
  })
  .superRefine(checkShape);
export type ConnectorInput = z.input<typeof ConnectorInputSchema>;
export type ConnectorInputParsed = z.infer<typeof ConnectorInputSchema>;

export const ConnectorStateSchema = z.enum(['stopped', 'starting', 'ready', 'failed']);
export type ConnectorState = z.infer<typeof ConnectorStateSchema>;

/** Live state of one running (or failed) connector server, for the settings screen. */
export const ConnectorRuntimeSchema = z.object({
  connectorId: z.string(),
  /** Sharing key: `<id>:<projectId>`, `<id>:pane:<paneId>` or `test:<id>`. */
  key: z.string(),
  projectId: z.string().optional(),
  state: ConnectorStateSchema,
  pid: z.number().int().optional(),
  panes: z.number().int(),
  inFlight: z.number().int(),
  lastUsed: z.number(),
  lastError: z.string().optional(),
});
export type ConnectorRuntime = z.infer<typeof ConnectorRuntimeSchema>;

/** What goes to the UI: never a secret value, only which names are set. */
export type ConnectorView = Connector & {
  secretsSet: string[];
  state: ConnectorState;
  panes: number;
  lastError?: string;
};

const firstLine = (s: string | undefined): string => (s ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '') ?? '';

/** `name — first line of the description`, each line cut to {@link TOOL_SUMMARY_LINE_MAX} characters. */
export function summarizeTools(tools: readonly Pick<ToolInfo, 'name' | 'description'>[]): string[] {
  return tools.map((t) => {
    const desc = firstLine(t.description);
    const line = desc ? `${t.name} — ${desc}` : t.name;
    return line.length > TOOL_SUMMARY_LINE_MAX ? `${line.slice(0, TOOL_SUMMARY_LINE_MAX - 1)}…` : line;
  });
}

/** Default policy from the server's own hints: read-only tools pass, anything else asks. */
export function defaultPolicy(annotations: ToolAnnotations | undefined): ToolPolicy {
  return { policy: annotations?.readOnlyHint === true ? 'allow' : 'ask', explicit: false };
}

// ---- settings screen (0.11, K8) ---------------------------------------------

/** The list/get result is built by the daemon and never validated again; the schema only carries the type. */
export const ConnectorViewSchema = z.custom<ConnectorView & { inProject?: boolean }>(() => true);
export type ConnectorListItem = z.infer<typeof ConnectorViewSchema>;

export const ConnectorTestResultSchema = z.object({
  ok: z.boolean(),
  serverName: z.string().optional(),
  serverVersion: z.string().optional(),
  tools: z.array(z.string()).optional(),
  ms: z.number(),
  error: z.string().optional(),
  /** Last lines of the server's stderr, secrets masked. */
  stderr: z.string().optional(),
});
export type ConnectorTestResult = z.infer<typeof ConnectorTestResultSchema>;

/** A pasted `mcpServers` JSON turned into connector inputs, plus what could not be used. */
export const ParsedServersSchema = z.object({
  items: z.array(z.custom<ConnectorInputParsed>(() => true)),
  warnings: z.array(z.string()),
});
export type ParsedServers = z.infer<typeof ParsedServersSchema>;

export const RuntimeCheckSchema = z.object({ found: z.boolean(), path: z.string().optional() });
export type RuntimeCheck = z.infer<typeof RuntimeCheckSchema>;

// ---- registry search (0.11, K7) ---------------------------------------------

export interface RegistryOptionalEnv {
  name: string;
  description?: string;
  isSecret: boolean;
}

/** One search result, ready for the screen: what it is, whether the Quadro can run it and the form it opens. */
export interface RegistryHit {
  registryName: string;
  title?: string;
  description: string;
  version: string;
  /** `active`, `deprecated`… as the registry says. */
  status: string;
  repoUrl?: string;
  packageTypes: string[];
  supported: boolean;
  /** Why it cannot be added (remote, package type). */
  reason?: string;
  /** Name of the connector already added from this registry entry. */
  addedAs?: string;
  draft?: { input: ConnectorInputParsed; warnings: string[]; optionalEnv: RegistryOptionalEnv[] };
}

export const RegistrySearchResultSchema = z.custom<{ items: RegistryHit[]; nextCursor?: string; error?: string }>(() => true);
export type RegistrySearchResult = z.infer<typeof RegistrySearchResultSchema>;

export const ConnectorUpdateSchema = z.object({ id: z.string(), current: z.string(), latest: z.string() });
export type ConnectorUpdate = z.infer<typeof ConnectorUpdateSchema>;
export const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/;

// ---- import from Claude Code and Codex (0.11, K9) ---------------------------

export const ImportOriginSchema = z.enum(['claude-user', 'claude-project', 'codex']);
export type ImportOrigin = z.infer<typeof ImportOriginSchema>;

/**
 * One server found in the CLIs' own config, as the screen shows it. Secret values never come here:
 * only the names of the variables that will go to the vault.
 */
export interface ImportCandidate {
  /** `<origin>:<server name>`, what `connectors.importApply` takes back. */
  key: string;
  origin: ImportOrigin;
  serverName: string;
  /** `ok` can be imported; `remote` is HTTP/SSE; `unreadable` used something the reader does not understand. */
  status: 'ok' | 'remote' | 'unreadable';
  reason?: string;
  /** Present when `status` is `ok`. */
  preview?: { name: string; command: string; args: string[]; env: Record<string, string>; secretNames: string[]; fixedCwd?: string };
  warnings: string[];
  /** Name of the catalog connector with the same command and args. */
  alreadyAdded?: string;
  /** Codex `enabled = false`: shown unchecked. */
  disabledThere?: boolean;
}

export const ImportScanResultSchema = z.custom<{ items: ImportCandidate[]; warnings: string[] }>(() => true);
export type ImportScanResult = z.infer<typeof ImportScanResultSchema>;

export const ImportApplyResultSchema = z.object({
  added: z.array(z.string()),
  errors: z.array(z.object({ key: z.string(), error: z.string() })),
});
export type ImportApplyResult = z.infer<typeof ImportApplyResultSchema>;
