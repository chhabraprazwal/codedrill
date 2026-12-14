import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getSafeStdoutResponse,
  mapHookEventToNormalized,
  maybeAutoStartDaemon,
  parseCliArgs,
  postEventToDaemon,
  resolveDaemonEntrypoint,
} from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliDistPath = path.resolve(__dirname, '../dist/cli.js');

function runCliAsync(
  args: string[],
  input: string,
): Promise<{ status: number | null; stdout: string; stderr: string; elapsedMs: number }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const child = spawn(process.execPath, [cliDistPath, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        status: code,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        elapsedMs: Date.now() - start,
      });
    });
    child.stdin.end(input, 'utf8');
  });
}

describe('@codedrill/hook-shim mapper & safety contract', () => {
  it('enforces critical stdout safety contract for all Antigravity hook events', () => {
    expect(getSafeStdoutResponse('PreToolUse')).toBe('{"decision":"allow"}');
    expect(getSafeStdoutResponse('Stop')).toBe('{}');
    expect(getSafeStdoutResponse('SessionStart')).toBe('{}');
    expect(getSafeStdoutResponse('PreInvocation')).toBe('{}');
    expect(getSafeStdoutResponse('PostToolUse')).toBe('{}');
    expect(getSafeStdoutResponse('PostInvocation')).toBe('{}');
    expect(getSafeStdoutResponse('UnknownEvent')).toBe('{}');
  });

  it('maps Antigravity camelCase JSON to NormalizedAgentEvent', () => {
    const ev = mapHookEventToNormalized({
      agent: 'antigravity',
      hookEvent: 'PostToolUse',
      rawStdin: JSON.stringify({
        sessionId: 'conv-42',
        rootSessionId: 'root-42',
        workspacePath: 'c:/repo',
        artifactDir: 'c:/artifacts/conv-42',
        toolCallId: 'tc-9',
        toolName: 'edit_file',
        toolInput: { Path: 'src/app.ts' },
        stepIdx: 3,
      }),
      nowMs: 1700000000123,
    });

    expect(ev).not.toBeNull();
    expect(ev?.type).toBe('FILE_MUTATED');
    expect(ev?.source).toBe('antigravity');
    expect(ev?.sessionId).toBe('conv-42');
    expect(ev?.metadata.filePath).toBe('src/app.ts');
    expect(ev?.metadata.toolCallId).toBe('tc-9');
    expect(ev?.metadata.stepIdx).toBe(3);
  });

  it('maps non-mutating PostToolUse to TOOL_END and Stop to AGENT_STOP', () => {
    const toolEnd = mapHookEventToNormalized({
      agent: 'antigravity',
      hookEvent: 'PostToolUse',
      rawStdin: JSON.stringify({
        sessionId: 'conv-1',
        workspacePath: '/repo',
        toolName: 'read_file',
        toolInput: { Path: 'README.md' },
      }),
    });
    expect(toolEnd?.type).toBe('TOOL_END');

    const stopEv = mapHookEventToNormalized({
      agent: 'antigravity',
      hookEvent: 'Stop',
      rawStdin: JSON.stringify({
        sessionId: 'conv-1',
        workspacePath: '/repo',
        fullyIdle: true,
        terminationReason: 'completed',
      }),
    });
    expect(stopEv?.type).toBe('AGENT_STOP');
    expect(stopEv?.metadata.fullyIdle).toBe(true);
    expect(stopEv?.metadata.terminationReason).toBe('completed');
  });

  it('returns null safely on empty or malformed stdin', () => {
    expect(
      mapHookEventToNormalized({
        agent: 'antigravity',
        hookEvent: 'PreToolUse',
        rawStdin: '',
      }),
    ).toBeNull();

    expect(
      mapHookEventToNormalized({
        agent: 'antigravity',
        hookEvent: 'Stop',
        rawStdin: '{not valid json',
      }),
    ).toBeNull();
  });

  it('parses CLI args with defaults and overrides', () => {
    expect(
      parseCliArgs(['--agent', 'antigravity', '--event', 'PreToolUse']),
    ).toEqual({
      agent: 'antigravity',
      event: 'PreToolUse',
      url: 'http://127.0.0.1:48210/api/events',
    });

    expect(
      parseCliArgs([
        '--agent=claude-code',
        '--event=Stop',
        '--url=http://127.0.0.1:49999/api/events',
      ]),
    ).toEqual({
      agent: 'claude-code',
      event: 'Stop',
      url: 'http://127.0.0.1:49999/api/events',
    });
  });

  it('fails open within timeout when daemon is unreachable or slow', async () => {
    const event = mapHookEventToNormalized({
      agent: 'antigravity',
      hookEvent: 'SessionStart',
      rawStdin: JSON.stringify({ sessionId: 's1', workspacePath: '/repo' }),
    })!;

    // Slow server that never responds before 50ms timeout
    const slowServer = createServer((_req: IncomingMessage, _res: ServerResponse) => {
      // intentionally hang
    });
    await new Promise<void>((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
    const addr = slowServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const start = Date.now();
    const ok = await postEventToDaemon(`http://127.0.0.1:${port}/api/events`, event, 50);
    const elapsed = Date.now() - start;

    slowServer.close();
    expect(ok).toBe(false);
    expect(elapsed).toBeLessThan(250);
  });

  it('delivers NormalizedAgentEvent to daemon and emits safe stdout via CLI binary', async () => {
    const received: unknown[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const preTool = await runCliAsync(
        [
          '--agent',
          'antigravity',
          '--event',
          'PreToolUse',
          '--url',
          `http://127.0.0.1:${port}/api/events`,
        ],
        JSON.stringify({
          sessionId: 'cli-sess-1',
          workspacePath: '/repo',
          toolName: 'run_command',
          command: 'npm test',
        }),
      );

      expect(preTool.status).toBe(0);
      expect(preTool.stdout.trim()).toBe('{"decision":"allow"}');
      expect(received).toHaveLength(1);
      expect((received[0] as { type: string }).type).toBe('TOOL_START');

      const stopMalformed = await runCliAsync(
        [
          '--agent',
          'antigravity',
          '--event',
          'Stop',
          '--url',
          `http://127.0.0.1:${port}/api/events`,
        ],
        '{{{malformed',
      );
      expect(stopMalformed.status).toBe(0);
      expect(stopMalformed.stdout.trim()).toBe('{}');
      expect(stopMalformed.stdout).not.toContain('continue');

      // Unreachable port: must fail open and exit 0 quickly
      const unreachable = await runCliAsync(
        [
          '--agent',
          'antigravity',
          '--event',
          'PreToolUse',
          '--url',
          'http://127.0.0.1:1/api/events',
        ],
        JSON.stringify({ sessionId: 'cli-sess-2', workspacePath: '/repo' }),
      );
      expect(unreachable.status).toBe(0);
      expect(unreachable.stdout.trim()).toBe('{"decision":"allow"}');
    } finally {
      server.close();
    }
  });

  it('respects CODEDRILL_AUTO_START=0 and skips non-localhost / privileged ports', () => {
    expect(resolveDaemonEntrypoint()).not.toBeNull();
    expect(maybeAutoStartDaemon('http://example.com:48210/api/events')).toBe(false);
    expect(maybeAutoStartDaemon('http://127.0.0.1:1/api/events')).toBe(false);

    const prev = process.env.CODEDRILL_AUTO_START;
    process.env.CODEDRILL_AUTO_START = '0';
    try {
      expect(maybeAutoStartDaemon('http://127.0.0.1:48210/api/events')).toBe(false);
    } finally {
      if (prev === undefined) {
        delete process.env.CODEDRILL_AUTO_START;
      } else {
        process.env.CODEDRILL_AUTO_START = prev;
      }
    }
  });
});
