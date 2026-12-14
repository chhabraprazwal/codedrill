import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANTIGRAVITY_HOOK_FIXTURES,
  MALFORMED_STDIN_CASES,
} from '../fixtures/antigravity-hooks.js';
import { NormalizedAgentEventSchema } from '@codedrill/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../../packages/hook-shim/dist/cli.js');

interface CliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

function runHookCli(args: string[], stdin: string): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, CODEDRILL_AUTO_START: '0' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({
        exitCode,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        durationMs: performance.now() - start,
      });
    });
    child.stdin.end(stdin);
  });
}

describe('Phase 1 Gate: codedrill-hook CLI e2e', () => {
  let mockServer: http.Server;
  let mockPort: number;
  const receivedEvents: unknown[] = [];

  let blackholeServer: http.Server;
  let blackholePort: number;

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        try {
          receivedEvents.push(JSON.parse(body));
        } catch {
          receivedEvents.push(body);
        }
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    mockPort = (mockServer.address() as { port: number }).port;

    // Server that accepts connections but never responds (to test 50ms AbortSignal timeout)
    blackholeServer = http.createServer(() => {
      // intentionally hang
    });
    await new Promise<void>((resolve) => blackholeServer.listen(0, '127.0.0.1', resolve));
    blackholePort = (blackholeServer.address() as { port: number }).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    blackholeServer.closeAllConnections?.();
    await new Promise<void>((resolve) => blackholeServer.close(() => resolve()));
  });

  it('delivers valid NormalizedAgentEvents and enforces strict stdout contracts for all Antigravity hooks', async () => {
    receivedEvents.length = 0;
    const url = `http://127.0.0.1:${mockPort}/api/events`;

    for (const fixture of Object.values(ANTIGRAVITY_HOOK_FIXTURES)) {
      const res = await runHookCli(
        ['--agent', 'antigravity', '--event', fixture.event, '--url', url],
        fixture.stdin,
      );

      expect(res.exitCode, `${fixture.name} exit code`).toBe(0);
      expect(JSON.parse(res.stdout), `${fixture.name} stdout`).toEqual(fixture.expectedStdout);

      if (fixture.event === 'PreToolUse') {
        expect(res.stdout).toBe('{"decision":"allow"}');
      } else {
        expect(res.stdout).toBe('{}');
        expect(res.stdout).not.toContain('continue');
        expect(res.stdout).not.toContain('injectSteps');
      }
    }

    expect(receivedEvents.length).toBe(Object.keys(ANTIGRAVITY_HOOK_FIXTURES).length);
    for (const ev of receivedEvents) {
      const parsed = NormalizedAgentEventSchema.safeParse(ev);
      expect(parsed.success, `Invalid event: ${JSON.stringify(ev)}`).toBe(true);
    }
  });

  it('exits 0 safely and emits safe stdout JSON on malformed/empty stdin', async () => {
    const url = `http://127.0.0.1:${mockPort}/api/events`;
    const eventsToCheck: Array<{ event: string; expected: string }> = [
      { event: 'PreToolUse', expected: '{"decision":"allow"}' },
      { event: 'Stop', expected: '{}' },
      { event: 'PostToolUse', expected: '{}' },
    ];

    for (const { event, expected } of eventsToCheck) {
      for (const bad of MALFORMED_STDIN_CASES) {
        const res = await runHookCli(
          ['--agent', 'antigravity', '--event', event, '--url', url],
          bad.stdin,
        );
        expect(res.exitCode, `${event} / ${bad.name} exitCode`).toBe(0);
        expect(res.stdout, `${event} / ${bad.name} stdout`).toBe(expected);
      }
    }
  });

  it('fails open without hanging when daemon is unreachable or unresponsive', async () => {
    // Warm up Node/OS cache once, then measure unreachable & hanging daemon calls
    const unreachableUrl = 'http://127.0.0.1:59991/api/events';
    await runHookCli(
      ['--agent', 'antigravity', '--event', 'PreToolUse', '--url', unreachableUrl],
      ANTIGRAVITY_HOOK_FIXTURES.preToolUseRunCommand.stdin,
    );

    const unreachableRes = await runHookCli(
      ['--agent', 'antigravity', '--event', 'PreToolUse', '--url', unreachableUrl],
      ANTIGRAVITY_HOOK_FIXTURES.preToolUseRunCommand.stdin,
    );
    expect(unreachableRes.exitCode).toBe(0);
    expect(unreachableRes.stdout).toBe('{"decision":"allow"}');

    const blackholeUrl = `http://127.0.0.1:${blackholePort}/api/events`;
    const blackholeRes = await runHookCli(
      ['--agent', 'antigravity', '--event', 'Stop', '--url', blackholeUrl],
      ANTIGRAVITY_HOOK_FIXTURES.stopFullyIdleTrue.stdin,
    );
    expect(blackholeRes.exitCode).toBe(0);
    expect(blackholeRes.stdout).toBe('{}');
    // Process spawn + 50ms AbortSignal timeout should finish well under 500ms
    expect(blackholeRes.durationMs).toBeLessThan(500);
  });

  it('in-process dispatch to unreachable and unresponsive daemon completes in <100ms', async () => {
    const {
      mapHookEventToNormalized,
      postEventToDaemon,
      getSafeStdoutResponse,
      DEFAULT_TIMEOUT_MS,
    } = await import('@codedrill/hook-shim');

    const normalized = mapHookEventToNormalized({
      agent: 'antigravity',
      hookEvent: 'PreToolUse',
      rawStdin: ANTIGRAVITY_HOOK_FIXTURES.preToolUseRunCommand.stdin,
    });
    expect(normalized).not.toBeNull();
    expect(getSafeStdoutResponse('PreToolUse')).toBe('{"decision":"allow"}');

    const unreachableUrl = 'http://127.0.0.1:59992/api/events';
    const start1 = performance.now();
    await postEventToDaemon(unreachableUrl, normalized!, DEFAULT_TIMEOUT_MS);
    const elapsed1 = performance.now() - start1;
    expect(elapsed1).toBeLessThan(100);

    const blackholeUrl = `http://127.0.0.1:${blackholePort}/api/events`;
    const start2 = performance.now();
    await postEventToDaemon(blackholeUrl, normalized!, DEFAULT_TIMEOUT_MS);
    const elapsed2 = performance.now() - start2;
    expect(elapsed2).toBeLessThan(100);
  });
});
