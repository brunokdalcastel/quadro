// MCP stdio server "quadro". Started by the agent CLI; talks to the daemon over loopback HTTP.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createControlClient } from './client.js';
import { fetchRole, registerTools } from './tools.js';

async function main(): Promise<void> {
  const url = process.env['QUADRO_URL'];
  const token = process.env['QUADRO_PANE_TOKEN'];
  if (!url || !token) {
    console.error('quadro-mcp: QUADRO_URL and QUADRO_PANE_TOKEN are required');
    process.exit(1);
  }
  const client = createControlClient(url, token);
  const role = await fetchRole(client);
  const server = new McpServer({ name: 'quadro', version: '0.1.0' });
  registerTools(server, client, role);
  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  console.error('quadro-mcp: fatal', e instanceof Error ? e.message : e);
  process.exit(1);
});
