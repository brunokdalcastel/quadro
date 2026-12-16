import { defaultPolicy, summarizeTools, type Connector, type ToolInfo } from '../../shared/connectors.js';
import { MODEL_READ_CAP_BYTES } from '../../shared/limits.js';
import type { ApprovalAction, Decision, Pane } from '../../shared/types.js';
import type { Logger } from '../log.js';
import { secretScan } from '../rules/secretScan.js';
import type { ConnectorsRepo } from '../store/repos/connectorsRepo.js';
import { allowedConnectors } from './access.js';
import { HubError, scopeFor, type ConnectorHub, type HubErrorCode, type Scope } from './hub.js';
import { decide } from './policy.js';
import { capOutput, redact } from './redact.js';
import { hitsText, RegistryError, toHit, type RegistryClient } from './registry.js';
import { renderToolResult } from './result.js';

export type ConnectorErrorCode =
  | 'CONNECTOR_NOT_FOUND'
  | 'CONNECTOR_NOT_ALLOWED'
  | 'TOOL_NOT_FOUND'
  | 'TOOL_BLOCKED'
  | 'CONNECTOR_DENIED'
  | 'SEARCH_UNAVAILABLE'
  | 'REGISTRY_UNAVAILABLE'
  | HubErrorCode;

/** What a connector tool answers the agent: always readable text, never an HTTP failure. */
export interface ConnectorAnswer {
  text: string;
  isError?: true;
  code?: ConnectorErrorCode;
}

/** Arguments shown in an approval are cut to this size. */
export const APPROVAL_DETAIL_MAX_BYTES = 2048;

export interface ConnectorServiceDeps {
  repo: ConnectorsRepo;
  panes: { get(id: string): Pane | undefined };
  projects: { get(id: string): { path: string } | undefined };
  hub: Pick<ConnectorHub, 'listTools' | 'call' | 'secretsOf' | 'stateOf'>;
  askUser(paneId: string, title: string, detail: string, actions?: readonly ApprovalAction[]): { approvalId: string; decision: Promise<Decision> };
  /** Project timeline (name, tool, pane, ms, result; never arguments or results). */
  record?(projectId: string, paneId: string, data: { name: string; tool: string; ms: number; result: 'ok' | 'error' | 'denied' }): void;
  log: Logger;
  now?: () => number;
  /** The official MCP Registry (K7). Absent → `SEARCH_UNAVAILABLE`. */
  registry?: Pick<RegistryClient, 'search'>;
}

class ConnectorFailure extends Error {
  constructor(
    readonly code: ConnectorErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const fail = (code: ConnectorErrorCode, message: string): never => {
  throw new ConnectorFailure(code, message);
};

type AgentPane = Extract<Pane, { kind: 'agent' }>;

interface Resolved {
  pane: AgentPane;
  connector: Connector;
  scope: Scope;
}

/** Text of the approval detail (pure): the arguments indented, secrets masked, cut to 2 KB. */
export function approvalDetail(args: Record<string, unknown>, secrets: readonly string[]): string {
  let json: string;
  try {
    json = JSON.stringify(args, null, 2) ?? '{}';
  } catch {
    json = '(argumentos não serializáveis)';
  }
  const masked = redact(json, secrets);
  const hit = secretScan(masked);
  if (hit) return `Os argumentos parecem conter um(a) ${hit.label} e foram ocultados. Campos: ${Object.keys(args).join(', ') || '(nenhum)'}`;
  return capOutput(masked, APPROVAL_DETAIL_MAX_BYTES);
}

/**
 * Glue between the `/control/connectors/*` routes and the hub (0.11, K4–K6): checks who may use what,
 * applies the tool policy (asking the user when needed) and turns every outcome into text for the agent.
 * Agents only read and call: nothing here creates, edits or enables a connector.
 */
export class ConnectorService {
  private readonly now: () => number;

  constructor(private readonly d: ConnectorServiceDeps) {
    this.now = d.now ?? Date.now;
  }

  async list(paneId: string): Promise<ConnectorAnswer> {
    return this.answer(async () => {
      const pane = this.agentPane(paneId);
      const usable = this.usable(pane);
      if (usable.length === 0) {
        return 'No connector is available to you in this project. Only the user adds and enables connectors (Configurações → Conectores).';
      }
      const lines = usable.map((c) => {
        const state = this.d.hub.stateOf(c.id).state;
        const tools = c.toolsCache ? `${c.toolsCache.length} tools` : 'tools not listed yet';
        return `- ${c.name}${c.description ? ` — ${c.description}` : ''} (${state}, ${tools})`;
      });
      return ['Connectors you can use (describe_connector before call_connector):', ...lines].join('\n');
    });
  }

  async describe(paneId: string, name: string, tool?: string): Promise<ConnectorAnswer> {
    return this.answer(async () => {
      const r = this.resolve(paneId, name);
      const tools = await this.d.hub.listTools(r.connector, r.scope);
      const policies = this.d.repo.get(r.connector.id)?.toolPolicies ?? r.connector.toolPolicies;
      if (tool === undefined) {
        if (tools.length === 0) return `Connector "${name}" has no tools.`;
        const lines = summarizeTools(tools).map((l, i) => {
          const t = tools[i] as ToolInfo;
          return policies[t.name]?.policy === 'block' ? `- ${l} [blocked by the user]` : `- ${l}`;
        });
        return [`Tools of "${name}" (describe_connector with tool for the input schema):`, ...lines].join('\n');
      }
      const t = tools.find((x) => x.name === tool);
      if (!t) fail('TOOL_NOT_FOUND', `connector "${name}" has no tool "${tool}"; describe_connector without tool lists them`);
      const info = t as ToolInfo;
      const text = [
        `${name} · ${info.name}${policies[info.name]?.policy === 'block' ? ' [blocked by the user]' : ''}`,
        info.description ?? '(no description)',
        'inputSchema:',
        JSON.stringify(info.inputSchema, null, 2),
      ].join('\n');
      return capOutput(text, MODEL_READ_CAP_BYTES);
    });
  }

  async call(
    paneId: string,
    name: string,
    tool: string,
    args: Record<string, unknown>,
    maxBytes: number = MODEL_READ_CAP_BYTES,
    /** Gets the id of the approval it waits on, so the caller can cancel it when the agent goes away. */
    onApprovalId?: (approvalId: string) => void,
  ): Promise<ConnectorAnswer> {
    let resolved: Resolved | undefined;
    const started = this.now();
    let outcome: 'ok' | 'error' | 'denied' = 'error';
    try {
      return await this.answer(async () => {
        const r = (resolved = this.resolve(paneId, name));
        const tools = await this.d.hub.listTools(r.connector, r.scope);
        const info = tools.find((t) => t.name === tool);
        if (!info) fail('TOOL_NOT_FOUND', `connector "${name}" has no tool "${tool}"; describe_connector lists them`);
        const current = this.d.repo.get(r.connector.id) ?? r.connector;
        const policy = current.toolPolicies[tool] ?? defaultPolicy(info?.annotations);
        const verdict = decide(r.pane.config.permissionMode, policy);
        if (verdict === 'deny') {
          outcome = 'denied';
          fail('TOOL_BLOCKED', `the user blocked "${name} · ${tool}"; do not try again`);
        }
        if (verdict === 'ask') {
          const detail = approvalDetail(args, this.d.hub.secretsOf(r.scope.key));
          const ask = this.d.askUser(paneId, `Permitir ${name} · ${tool}?`, detail, ['allow_always']);
          if (ask.approvalId) onApprovalId?.(ask.approvalId);
          const d = await ask.decision;
          if (d === 'deny') {
            outcome = 'denied';
            fail('CONNECTOR_DENIED', `the user denied this call to "${name} · ${tool}"`);
          }
          if (d === 'allow_always') this.d.repo.setToolPolicy(r.connector.id, tool, { policy: 'allow', explicit: true }, this.now());
        }
        const res = await this.d.hub.call(current, r.scope, tool, args);
        outcome = res.isError === true ? 'error' : 'ok';
        return renderToolResult(res, { name, tool, maxBytes, secrets: this.d.hub.secretsOf(r.scope.key) });
      });
    } finally {
      if (resolved) {
        try {
          this.d.record?.(resolved.pane.projectId, paneId, { name, tool, ms: this.now() - started, result: outcome });
        } catch (e) {
          this.d.log.warn('connector call event failed', { err: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  }

  /** Catalog search (K7): suggests, never installs. Only the user adds connectors. */
  async search(paneId: string, query: string): Promise<ConnectorAnswer> {
    return this.answer(async () => {
      this.agentPane(paneId);
      const registry = this.d.registry;
      if (!registry) return fail('SEARCH_UNAVAILABLE', 'connector search is not available. Only the user adds connectors (Configurações → Conectores).');
      let page;
      try {
        page = await registry.search(query, undefined, 10);
      } catch (e) {
        if (e instanceof RegistryError) return fail('REGISTRY_UNAVAILABLE', e.message);
        throw e;
      }
      const catalog = this.d.repo.list();
      return hitsText(query, page.servers.map((s) => toHit(s, catalog)));
    });
  }

  // ---- internals -------------------------------------------------------------

  private async answer(fn: () => Promise<string>): Promise<ConnectorAnswer> {
    try {
      return { text: await fn() };
    } catch (e) {
      if (e instanceof ConnectorFailure || e instanceof HubError) return { text: `${e.code}: ${e.message}`, isError: true, code: e.code };
      this.d.log.error('connector tool failed', { err: e instanceof Error ? e.message : String(e) });
      return { text: 'CONNECTOR_FAILED: internal error', isError: true, code: 'CONNECTOR_FAILED' };
    }
  }

  private agentPane(paneId: string): AgentPane {
    const pane = this.d.panes.get(paneId);
    if (!pane || pane.kind !== 'agent') return fail('CONNECTOR_NOT_ALLOWED', 'connectors are only available to agent panes');
    return pane;
  }

  /** Connectors of the project this pane may use: enabled in the project, switched on, inside a worker's subset. */
  private usable(pane: AgentPane): Connector[] {
    const enabled = this.d.repo.projects
      .enabledFor(pane.projectId)
      .map((id) => this.d.repo.get(id))
      .filter((c): c is Connector => c !== undefined && c.enabled);
    const names = new Set(allowedConnectors({ role: pane.config.role, projectEnabled: enabled.map((c) => c.name), workerSubset: pane.config.connectors }));
    return enabled.filter((c) => names.has(c.name));
  }

  private resolve(paneId: string, name: string): Resolved {
    const pane = this.agentPane(paneId);
    const connector = this.d.repo.getByName(name);
    if (!connector) return fail('CONNECTOR_NOT_FOUND', `there is no connector "${name}"; list_connectors shows the ones you can use`);
    if (!this.usable(pane).some((c) => c.id === connector.id)) {
      return fail('CONNECTOR_NOT_ALLOWED', `connector "${name}" is not available to you here; list_connectors shows the ones you can use`);
    }
    const project = this.d.projects.get(pane.projectId);
    if (!project) return fail('CONNECTOR_NOT_ALLOWED', 'project not found');
    return { pane, connector, scope: scopeFor(connector, pane.projectId, pane.id, project.path) };
  }
}
