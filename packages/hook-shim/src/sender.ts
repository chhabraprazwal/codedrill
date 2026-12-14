import http from 'node:http';
import https from 'node:https';
import type { NormalizedAgentEvent } from '@codedrill/shared';

export const DEFAULT_DAEMON_URL = 'http://127.0.0.1:48210/api/events';
export const DEFAULT_TIMEOUT_MS = 50;

export type FetchLike = typeof fetch;

export interface PostEventResult {
  ok: boolean;
  connectionRefused: boolean;
}

function postViaNodeHttp(
  url: string,
  body: string,
  timeoutMs: number,
): Promise<PostEventResult> {
  return new Promise<PostEventResult>((resolve) => {
    let settled = false;
    const finish = (result: PostEventResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const parsed = new URL(url);
      const transport = parsed.protocol === 'https:' ? https : http;
      const bodyBuffer = Buffer.from(body, 'utf8');
      const signal = AbortSignal.timeout(timeoutMs);

      const req = transport.request(
        parsed,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': bodyBuffer.length,
            connection: 'close',
          },
          signal,
        },
        (res) => {
          const ok =
            typeof res.statusCode === 'number' &&
            res.statusCode >= 200 &&
            res.statusCode < 300;
          res.resume();
          finish({ ok, connectionRefused: false });
        },
      );

      req.on('error', (err: NodeJS.ErrnoException) => {
        const connectionRefused =
          err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET';
        finish({ ok: false, connectionRefused });
      });
      req.end(bodyBuffer);
    } catch {
      finish({ ok: false, connectionRefused: false });
    }
  });
}

export async function postEventToDaemonDetailed(
  url: string,
  event: NormalizedAgentEvent,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchImpl?: FetchLike,
): Promise<PostEventResult> {
  const body = JSON.stringify(event);

  if (fetchImpl) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { ok: response.ok, connectionRefused: false };
    } catch (err) {
      const cause = (err as { cause?: { code?: string } })?.cause;
      const code = (err as NodeJS.ErrnoException)?.code ?? cause?.code;
      return {
        ok: false,
        connectionRefused: code === 'ECONNREFUSED' || code === 'ECONNRESET',
      };
    }
  }

  return postViaNodeHttp(url, body, timeoutMs);
}

export async function postEventToDaemon(
  url: string,
  event: NormalizedAgentEvent,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchImpl?: FetchLike,
): Promise<boolean> {
  const result = await postEventToDaemonDetailed(url, event, timeoutMs, fetchImpl);
  return result.ok;
}
