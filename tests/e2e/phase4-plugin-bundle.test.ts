import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureDaemonRunning } from '@codedrill/mcp-server';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '../../plugins/antigravity');
const PLUGIN_DIST = path.join(PLUGIN_ROOT, 'dist');

const REQUIRED_HOOK_EVENTS = [
  'SessionStart',
  'PreInvocation',
  'PreToolUse',
  'PostToolUse',
  'PostInvocation',
  'Stop',
] as const;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate ephemeral port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function runNodeScript(
  scriptPath: string,
  args: string[],
  stdin: string,
  env?: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      cwd,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c.toString()));
    child.stderr.on('data', (c) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (exitCode) =>
      resolve({ exitCode, stdout: stdout.trim(), stderr: stderr.trim() }),
    );
    child.stdin.end(stdin);
  });
}

describe('Phase 4 Gate: plugins/antigravity/ self-contained bundle & auto-start validation', () => {
  it('validates plugin.json manifest syntax, required fields, and logo asset', () => {
    const manifestPath = path.join(PLUGIN_ROOT, 'plugin.json');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      name: string;
      displayName: string;
      version: string;
      description: string;
      logo?: string;
    };

    expect(manifest.name).toBe('codedrill');
    expect(manifest.displayName).toBeTruthy();
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.description.length).toBeGreaterThan(10);

    if (manifest.logo) {
      expect(fs.existsSync(path.join(PLUGIN_ROOT, manifest.logo))).toBe(true);
    }
  });

  it('validates all 4 self-contained artifacts in plugins/antigravity/dist/', () => {
    for (const rel of ['hook-shim.mjs', 'daemon.mjs', 'mcp-server.mjs', 'ui/index.html']) {
      const fullPath = path.join(PLUGIN_DIST, rel);
      expect(fs.existsSync(fullPath), `Missing bundled artifact: ${fullPath}`).toBe(true);
      expect(fs.statSync(fullPath).size, `Empty bundled artifact: ${fullPath}`).toBeGreaterThan(0);
    }
  });

  it('validates hooks.json covers all 6 Antigravity events with timeout: 3 and bundled hook-shim.mjs', async () => {
    const hooksPath = path.join(PLUGIN_ROOT, 'hooks.json');
    expect(fs.existsSync(hooksPath)).toBe(true);

    const raw = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as Record<string, unknown>;
    const telemetry = raw['codedrill-telemetry'] as Record<string, unknown>;
    expect(telemetry).toBeDefined();
    expect(telemetry.enabled).toBe(true);

    for (const eventName of REQUIRED_HOOK_EVENTS) {
      const entries = telemetry[eventName] as Array<Record<string, unknown>>;
      expect(Array.isArray(entries), `Missing event array for ${eventName}`).toBe(true);
      expect(entries.length).toBeGreaterThan(0);

      const leafHooks: Array<{ type: string; command: string; timeout: number }> = [];
      for (const entry of entries) {
        if (Array.isArray(entry.hooks)) {
          for (const nested of entry.hooks as Array<{ type: string; command: string; timeout: number }>) {
            leafHooks.push(nested);
          }
        } else {
          leafHooks.push(entry as { type: string; command: string; timeout: number });
        }
      }

      expect(leafHooks.length, `No leaf hooks for ${eventName}`).toBeGreaterThan(0);
      for (const hook of leafHooks) {
        expect(hook.type).toBe('command');
        expect(hook.timeout, `${eventName} hook timeout must be 3`).toBe(3);
        expect(hook.command).toBe(`node ./dist/hook-shim.mjs --agent antigravity --event ${eventName}`);
        expect(hook.command).not.toContain('${PLUGIN_ROOT}');
      }
    }

    // Smoke-test relative ./dist/hook-shim.mjs executed with cwd = PLUGIN_ROOT (mirroring Antigravity)
    const preTool = await runNodeScript(
      './dist/hook-shim.mjs',
      ['--agent', 'antigravity', '--event', 'PreToolUse', '--url', 'http://127.0.0.1:59995/api/events'],
      JSON.stringify({ sessionId: 'bundle-smoke', workspacePath: PLUGIN_ROOT, toolName: 'run_command' }),
      { CODEDRILL_AUTO_START: '0' },
      PLUGIN_ROOT,
    );
    expect(preTool.exitCode).toBe(0);
    expect(preTool.stdout).toBe('{"decision":"allow"}');

    const stopRes = await runNodeScript(
      './dist/hook-shim.mjs',
      ['--agent', 'antigravity', '--event', 'Stop', '--url', 'http://127.0.0.1:59995/api/events'],
      JSON.stringify({ sessionId: 'bundle-smoke', workspacePath: PLUGIN_ROOT, fullyIdle: true }),
      { CODEDRILL_AUTO_START: '0' },
      PLUGIN_ROOT,
    );
    expect(stopRes.exitCode).toBe(0);
    expect(stopRes.stdout).toBe('{}');
  });

  it('validates mcp_config.json syntax and resolved bundled mcp-server.mjs target', () => {
    const mcpConfigPath = path.join(PLUGIN_ROOT, 'mcp_config.json');
    expect(fs.existsSync(mcpConfigPath)).toBe(true);

    const config = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };

    expect(config.mcpServers).toBeDefined();
    const serverEntry = config.mcpServers.codedrill_mcp;
    expect(serverEntry).toBeDefined();
    expect(serverEntry.command).toBe('node');
    expect(Array.isArray(serverEntry.args)).toBe(true);
    expect(serverEntry.args[0]).toBe('${PLUGIN_ROOT}/dist/mcp-server.mjs');

    const resolvedCli = path.resolve(
      serverEntry.args[0].replace('${PLUGIN_ROOT}', PLUGIN_ROOT),
    );
    expect(fs.existsSync(resolvedCli), `Resolved MCP server CLI missing: ${resolvedCli}`).toBe(true);
  });

  it('validates skills/drill-status/SKILL.md frontmatter and instructions', () => {
    const skillPath = path.join(PLUGIN_ROOT, 'skills/drill-status/SKILL.md');
    expect(fs.existsSync(skillPath)).toBe(true);

    const content = fs.readFileSync(skillPath, 'utf8');
    expect(content).toMatch(/^---\r?\n[\s\S]*?name:\s*drill-status[\s\S]*?---/);
    expect(content).toMatch(/description:/);
    expect(content).toContain('/drill-status');
    expect(content).toContain('get_comprehension_debt_summary');
    expect(content).toContain('get_pending_drill');
  });

  it('auto-starts the bundled daemon on an ephemeral port, serves bundled UI, seeds demo drill, and cleans up', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-autostart-e2e-'));
    const dbPath = path.join(tmpDir, 'state.db');
    const pidFile = path.join(tmpDir, 'daemon.pid');
    const wrapperPath = path.join(tmpDir, 'launch-bundled-daemon.mjs');
    const bundledDaemonUrl = pathToFileURL(path.join(PLUGIN_DIST, 'daemon.mjs')).href;
    const bundledUiDir = path.join(PLUGIN_DIST, 'ui');

    // Tiny wrapper that records its PID for guaranteed teardown, then runs the real bundled daemon.mjs
    fs.writeFileSync(
      wrapperPath,
      [
        `import fs from 'node:fs';`,
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
        `await import(${JSON.stringify(bundledDaemonUrl)});`,
      ].join('\n'),
      'utf8',
    );

    const port = await getFreePort();
    const daemonUrl = `http://127.0.0.1:${port}`;
    const prevDb = process.env.CODEDRILL_DB_PATH;
    const prevSeed = process.env.CODEDRILL_SEED_DEMO;
    const prevUi = process.env.CODEDRILL_UI_DIST_DIR;
    const prevAuto = process.env.CODEDRILL_AUTO_START;

    process.env.CODEDRILL_DB_PATH = dbPath;
    process.env.CODEDRILL_SEED_DEMO = '1';
    process.env.CODEDRILL_UI_DIST_DIR = bundledUiDir;
    delete process.env.CODEDRILL_AUTO_START;

    try {
      const started = await ensureDaemonRunning({
        daemonUrl,
        daemonScriptPath: wrapperPath,
        pollTimeoutMs: 4000,
        pollIntervalMs: 100,
      });
      expect(started).toBe(true);

      const healthRes = await fetch(`${daemonUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { status: string };
      expect(health.status).toBe('ok');

      const uiRes = await fetch(`${daemonUrl}/`);
      expect(uiRes.status).toBe(200);
      expect(uiRes.headers.get('content-type')).toContain('text/html');
      const uiHtml = await uiRes.text();
      expect(uiHtml).toContain('<!doctype html>');
      expect(uiHtml).toContain('<div id="root">');

      const pendingRes = await fetch(`${daemonUrl}/api/drills/pending`);
      expect(pendingRes.status).toBe(200);
      const pending = (await pendingRes.json()) as { drill: { id: string } | null };
      expect(pending.drill).not.toBeNull();
    } finally {
      if (prevDb === undefined) delete process.env.CODEDRILL_DB_PATH;
      else process.env.CODEDRILL_DB_PATH = prevDb;

      if (prevSeed === undefined) delete process.env.CODEDRILL_SEED_DEMO;
      else process.env.CODEDRILL_SEED_DEMO = prevSeed;

      if (prevUi === undefined) delete process.env.CODEDRILL_UI_DIST_DIR;
      else process.env.CODEDRILL_UI_DIST_DIR = prevUi;

      if (prevAuto === undefined) delete process.env.CODEDRILL_AUTO_START;
      else process.env.CODEDRILL_AUTO_START = prevAuto;

      if (fs.existsSync(pidFile)) {
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        if (Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid);
          } catch {
            // Already exited
          }
        }
      }

      // Brief delay so Windows releases SQLite file handle before rmSync
      await new Promise((r) => setTimeout(r, 150));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
