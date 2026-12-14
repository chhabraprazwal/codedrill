#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const pluginSourceDir = path.join(repoRoot, 'plugins', 'antigravity');
const pluginDistDir = path.join(pluginSourceDir, 'dist');
const bundledDaemonPath = path.join(pluginDistDir, 'daemon.mjs');
const bundledUiPath = path.join(pluginDistDir, 'ui', 'index.html');
const monorepoDaemonPath = path.join(repoRoot, 'packages', 'daemon', 'dist', 'cli.js');
const defaultPluginInstallDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'codedrill');

function parseArgs(argv) {
  let noInstall = false;
  let noOpen = false;
  let help = false;
  let port = Number(process.env.CODEDRILL_PORT || 48210);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-install') {
      noInstall = true;
    } else if (arg === '--no-open') {
      noOpen = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--port' && i + 1 < argv.length) {
      port = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    }
  }

  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    port = 48210;
  }

  return { noInstall, noOpen, help, port };
}

function checkHealth(port, timeoutMs = 300) {
  return new Promise((resolve) => {
    const req = http.get(
      `http://127.0.0.1:${port}/api/health`,
      { signal: AbortSignal.timeout(timeoutMs) },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on('error', () => resolve(false));
  });
}

async function waitForHealth(port, maxWaitMs = 3000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (await checkHealth(port, 300)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function runNpmScript(scriptName) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npmCmd, ['run', scriptName], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`npm run ${scriptName} failed with exit code ${result.status ?? 1}`);
  }
}

function installAntigravityPlugin(targetDir) {
  mkdirSync(targetDir, { recursive: true });
  const targetDist = path.join(targetDir, 'dist');
  if (existsSync(targetDist)) {
    rmSync(targetDist, { recursive: true, force: true });
  }

  const entriesToCopy = [
    'plugin.json',
    'hooks.json',
    'mcp_config.json',
    'README.md',
    'assets',
    'skills',
    'dist',
  ];

  for (const entry of entriesToCopy) {
    const src = path.join(pluginSourceDir, entry);
    if (existsSync(src)) {
      cpSync(src, path.join(targetDir, entry), { recursive: true, force: true });
    }
  }
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {
    // Non-fatal if browser cannot be opened in headless environments
  }
}

async function main() {
  const { noInstall, noOpen, help, port } = parseArgs(process.argv.slice(2));

  if (help) {
    console.log(
      [
        'CodeDrill — 1-step local launcher & Antigravity plugin installer',
        '',
        'Usage: codedrill [options]',
        '',
        'Options:',
        '  --port <port>   Port for local daemon on 127.0.0.1 (default: 48210)',
        '  --no-install    Skip copying the self-contained plugin to ~/.gemini/config/plugins/codedrill',
        '  --no-open       Skip opening http://127.0.0.1:<port> in your default browser',
        '  -h, --help      Show this help message',
      ].join('\n'),
    );
    return;
  }

  // 1. Build & bundle plugin if artifacts are missing
  if (!existsSync(bundledDaemonPath) || !existsSync(bundledUiPath)) {
    console.log('[codedrill] Building packages and self-contained plugin bundle...');
    runNpmScript('build');
    runNpmScript('bundle:plugin');
  }

  // 2. Register self-contained plugin bundle in ~/.gemini/config/plugins/codedrill
  if (!noInstall) {
    installAntigravityPlugin(defaultPluginInstallDir);
    console.log(`[codedrill] Antigravity plugin installed -> ${defaultPluginInstallDir}`);
  }

  // 3. Start background daemon if not already running (seeding a demo drill on first launch)
  const baseUrl = `http://127.0.0.1:${port}`;
  let running = await checkHealth(port);
  if (!running) {
    const daemonEntry = existsSync(bundledDaemonPath) ? bundledDaemonPath : monorepoDaemonPath;
    if (!existsSync(daemonEntry)) {
      throw new Error(`Daemon entrypoint not found at ${daemonEntry}`);
    }
    const child = spawn(process.execPath, [daemonEntry], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        CODEDRILL_PORT: String(port),
        CODEDRILL_SEED_DEMO: process.env.CODEDRILL_SEED_DEMO ?? '1',
      },
    });
    child.unref();
    running = await waitForHealth(port, 3000);
  }

  console.log('');
  console.log(`CodeDrill is ${running ? 'running' : 'starting'} at ${baseUrl}`);
  console.log(`  UI & Debt Map : ${baseUrl}`);
  console.log(`  Health check  : ${baseUrl}/api/health`);
  if (!noInstall) {
    console.log(`  Plugin bundle : ${defaultPluginInstallDir}`);
  }
  console.log('');

  // 4. Open browser unless suppressed
  if (!noOpen && running) {
    openBrowser(baseUrl);
  }
}

main().catch((err) => {
  console.error(`[codedrill] Failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
