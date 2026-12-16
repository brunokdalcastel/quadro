import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  CONNECTOR_TOOL_NAMES,
  ConnectorToolDescriptions,
  ConnectorToolSchemas,
  COORDINATOR_TOOL_NAMES,
  CoordinatorToolDescriptions,
  CoordinatorToolSchemas,
  LONG_TOOLS,
  TOOL_NAMES,
  ToolDescriptions,
  ToolSchemas,
} from '../shared/mcpSchemas.js';
import type { ControlClient } from './client.js';

/** The permission tool blocks until the user decides in the Quadro UI, so it has no practical timeout. */
export const PERMISSION_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export type Role = 'coordinator' | 'master' | 'worker' | 'solo';

function text(t: string) {
  return { content: [{ type: 'text' as const, text: t }] };
}

/** Slack added to a wait's own timeout so the HTTP call outlives the wait it carries. */
const WAIT_SLACK_MS = 30_000;
const DEFAULT_WAIT_MS = 120_000;

function isError(t: string) {
  return { content: [{ type: 'text' as const, text: t }], isError: true };
}

/**
 * Registers only the tools allowed for `role`: `permission_prompt` and the connector gateway for all,
 * orchestration tools for team leads (masters) and the coordinator tools for the project coordinator.
 */
export function registerTools(server: McpServer, client: ControlClient, role: Role): void {
  if (role === 'master') registerOrchestrationTools(server, client);
  if (role === 'coordinator') registerCoordinatorTools(server, client);
  registerConnectorTools(server, client);
  server.registerTool(
    'permission_prompt',
    {
      description: 'Internal: asks the Quadro user to approve a tool call. Used by the CLI via --permission-prompt-tool.',
      inputSchema: {
        tool_name: z.string(),
        input: z.record(z.string(), z.unknown()),
        tool_use_id: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const decision = await client.post<unknown>('/control/permission', args, PERMISSION_TIMEOUT_MS);
        return text(JSON.stringify(decision));
      } catch (e) {
        // Fail closed: if the daemon is unreachable the tool call is denied.
        return text(JSON.stringify({ behavior: 'deny', message: `Quadro approval failed: ${e instanceof Error ? e.message : String(e)}` }));
      }
    },
  );
}

function registerOrchestrationTools(server: McpServer, client: ControlClient): void {
  for (const name of TOOL_NAMES) {
    server.registerTool(
      name,
      { description: ToolDescriptions[name], inputSchema: ToolSchemas[name].shape },
      async (args: Record<string, unknown>) => {
        const wait = LONG_TOOLS.has(name) ? (typeof args['timeoutMs'] === 'number' ? args['timeoutMs'] : DEFAULT_WAIT_MS) + WAIT_SLACK_MS : undefined;
        try {
          const r = await client.post<{ ok: boolean; result?: unknown; error?: string }>(`/control/tool/${name}`, args, wait);
          if (!r.ok) return isError(r.error ?? 'tool failed');
          return text(JSON.stringify(r.result));
        } catch (e) {
          return isError(e instanceof Error ? e.message : String(e));
        }
      },
    );
  }
}

/** Creating or reconfiguring a lead starts a CLI and may read its model catalog: more than the default 30 s. */
const COORDINATOR_TOOL_TIMEOUT_MS = 120_000;

function registerCoordinatorTools(server: McpServer, client: ControlClient): void {
  for (const name of COORDINATOR_TOOL_NAMES) {
    // Only the shape goes to the MCP SDK; the daemon re-validates with the full schema (refinements included).
    server.registerTool(name, { description: CoordinatorToolDescriptions[name], inputSchema: CoordinatorToolSchemas[name].shape }, async (args: Record<string, unknown>) => {
      try {
        const r = await client.post<{ ok: boolean; result?: unknown; error?: string }>(`/control/tool/${name}`, args, COORDINATOR_TOOL_TIMEOUT_MS);
        if (!r.ok) return isError(r.error ?? 'tool failed');
        return text(JSON.stringify(r.result));
      } catch (e) {
        return isError(e instanceof Error ? e.message : String(e));
      }
    });
  }
}

/** Route of each connector tool under `/control/connectors/`. */
const CONNECTOR_ROUTE = { list_connectors: 'list', describe_connector: 'describe', call_connector: 'call', search_connectors: 'search' } as const;

/**
 * Connector gateway (0.11, K4), for every role. A call may wait for the user's approval, so it has no
 * practical timeout; a transport failure comes back as error text, never as a thrown error.
 */
export function registerConnectorTools(server: McpServer, client: ControlClient): void {
  for (const name of CONNECTOR_TOOL_NAMES) {
    server.registerTool(name, { description: ConnectorToolDescriptions[name], inputSchema: ConnectorToolSchemas[name].shape }, async (args: Record<string, unknown>) => {
      try {
        const timeout = name === 'call_connector' ? PERMISSION_TIMEOUT_MS : undefined;
        const r = await client.post<{ ok: boolean; result?: { text?: unknown; isError?: unknown }; error?: string }>(`/control/connectors/${CONNECTOR_ROUTE[name]}`, args, timeout);
        if (!r.ok || typeof r.result?.text !== 'string') return isError(r.error ?? 'connector tool failed');
        return r.result.isError === true ? isError(r.result.text) : text(r.result.text);
      } catch (e) {
        return isError(`Quadro connector gateway failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }
}

export async function fetchRole(client: ControlClient): Promise<Role> {
  const who = await client.get<{ role?: unknown }>('/control/whoami');
  if (who.role === 'coordinator' || who.role === 'master' || who.role === 'worker' || who.role === 'solo') return who.role;
  throw new Error('whoami returned an unknown role');
}
