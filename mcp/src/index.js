#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MiSubClient } from './client.js';
import { registerTools } from './tools.js';

async function main() {
  const server = new McpServer({
    name: 'misub-mcp',
    version: '1.0.0',
  });

  const client = new MiSubClient();
  registerTools(server, client);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(err => {
  console.error('[misub-mcp] Fatal error:', err);
  process.exit(1);
});
