#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createCodeDrillMcpServer, ensureDaemonRunning } from './index.js';

async function main(): Promise<void> {
  // Best-effort auto-start of local daemon in background on startup
  void ensureDaemonRunning();

  const server = createCodeDrillMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[codedrill-mcp] Fatal error:', err);
  process.exit(1);
});
