#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSafeStdoutResponse, mapHookEventToNormalized } from './mapper.js';
import {
  DEFAULT_DAEMON_URL,
  DEFAULT_TIMEOUT_MS,
  postEventToDaemonDetailed,
} from './sender.js';

export interface ParsedCliArgs {
  agent: string;
  event: string;
  url: string;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  let agent = 'antigravity';
  let event = '';
  let url = DEFAULT_DAEMON_URL;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--agent' && i + 1 < argv.length) {
      agent = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--agent=')) {
      agent = arg.slice('--agent='.length);
    } else if (arg === '--event' && i + 1 < argv.length) {
      event = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--event=')) {
      event = arg.slice('--event='.length);
    } else if (arg === '--url' && i + 1 < argv.length) {
      url = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length);
    }
  }

  return { agent, event, url };
}

export function resolveDaemonEntrypoint(
  fromDir: string = path.dirname(fileURLToPath(import.meta.url)),
): string | null {
  const candidates = [
    path.resolve(fromDir, 'daemon.mjs'),
    path.resolve(fromDir, '../../daemon/dist/cli.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function maybeAutoStartDaemon(url: string): boolean {
  if (process.env.CODEDRILL_AUTO_START === '0') {
    return false;
  }

  let port: string | undefined;
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return false;
    }
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
        return false;
      }
      port = String(portNum);
    }
  } catch {
    return false;
  }

  const daemonEntry = resolveDaemonEntrypoint();
  if (!daemonEntry) {
    return false;
  }

  try {
    const child = spawn(process.execPath, [daemonEntry], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        ...(port ? { CODEDRILL_PORT: port } : {}),
      },
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function readStdinWithCap(maxWaitMs = 150): Promise<string> {
  if (process.stdin.isTTY) {
    return '';
  }

  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
      process.stdin.removeListener('error', onError);
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onData = (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    };
    const onEnd = () => finish();
    const onError = () => finish();

    const timer = setTimeout(finish, maxWaitMs);
    timer.unref();

    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onError);
    process.stdin.resume();
  });
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const { agent, event, url } = parseCliArgs(argv);
  const safeResponse = getSafeStdoutResponse(event);

  try {
    const rawStdin = await readStdinWithCap();
    const normalized = mapHookEventToNormalized({
      agent,
      hookEvent: event,
      rawStdin,
    });

    if (normalized) {
      const result = await postEventToDaemonDetailed(url, normalized, DEFAULT_TIMEOUT_MS);
      if (!result.ok && result.connectionRefused && event === 'SessionStart') {
        maybeAutoStartDaemon(url);
      }
    }
  } catch {
    // Always fail open
  } finally {
    process.stdout.write(`${safeResponse}\n`);
  }
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('cli.js') ||
    process.argv[1].endsWith('cli.ts') ||
    process.argv[1].endsWith('hook-shim.mjs') ||
    process.argv[1].endsWith('codedrill-hook') ||
    process.argv[1].endsWith('codedrill-hook.cmd'));

if (isDirectRun) {
  runCli().catch(() => {
    // Never fail closed
  });
}
