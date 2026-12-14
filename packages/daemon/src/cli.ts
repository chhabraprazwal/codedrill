#!/usr/bin/env node
import { createDaemonServer } from './server.js';

async function main(): Promise<void> {
  const daemon = createDaemonServer();
  const info = await daemon.start();
  console.log(`[codedrill-daemon] listening on ${info.url} (ws: ${info.wsUrl})`);

  const shutdown = async () => {
    console.log('[codedrill-daemon] shutting down...');
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((err) => {
  console.error('[codedrill-daemon] fatal startup error:', err);
  process.exit(1);
});
