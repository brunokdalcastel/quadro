// Fake MCP server (stdio) for the connector tests. Not packaged.
// Tools: echo (read-only), env_dump, image, slow, write_thing (no readOnlyHint), child_pid.
// With FAKE_MCP_CHILD=1 it starts a long-lived child and ignores stdin closing,
// so the test can check that the gateway kills the whole tree.
import { spawn } from 'node:child_process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

let child;
if (process.env.FAKE_MCP_CHILD === '1') {
  child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  setInterval(() => {}, 1000);
  process.stdin.on('end', () => {
    /* stays alive on purpose */
  });
}

process.stderr.write(`fake-mcp starting, token=${process.env.API_TOKEN ?? ''}\n`);

const server = new McpServer({ name: 'fake-mcp', version: '1.0.0' });
server.registerTool('echo', { description: 'Echoes the message', inputSchema: { message: z.string() }, annotations: { readOnlyHint: true } }, async ({ message }) => ({
  content: [{ type: 'text', text: message }],
}));
server.registerTool('env_dump', { description: 'Dumps the environment', annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: 'text', text: JSON.stringify(process.env) }],
}));
server.registerTool('image', { description: 'A tiny image', annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: 'image', data: Buffer.alloc(2048).toString('base64'), mimeType: 'image/png' }],
}));
server.registerTool('slow', { description: 'Waits', inputSchema: { ms: z.number().int() } }, async ({ ms }) => {
  await new Promise((r) => setTimeout(r, ms));
  return { content: [{ type: 'text', text: 'done' }] };
});
server.registerTool('write_thing', { description: 'Writes something', inputSchema: { what: z.string() } }, async ({ what }) => ({
  content: [{ type: 'text', text: `wrote ${what}` }],
}));
server.registerTool('child_pid', { description: 'Pid of the child process' }, async () => ({
  content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, child: child?.pid ?? null }) }],
}));

await server.connect(new StdioServerTransport());
