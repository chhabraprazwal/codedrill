import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DrillResultSubmissionSchema,
  MicroDrillSchema,
  NormalizedAgentEventSchema,
  WsServerMessage,
} from '@codedrill/shared';
import { createDemoDrill, createDemoDrillPack } from './demo-pack.js';
import { buildDiffSummaryDiagram } from './diff-summary.js';
import { DaemonStore, getDefaultDbPath } from './store.js';
import { getDefaultWarmupMs, SessionWaitStateMachine } from './state-machine.js';
import { DrillPipeline, getDefaultDebounceMs, PreWarmQueue } from './prewarm-queue.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

export interface DaemonServerOptions {
  port?: number;
  dbPath?: string;
  warmupMs?: number;
  debounceMs?: number;
  uiDistDir?: string;
  seedDemo?: boolean;
  pipeline?: DrillPipeline;
  now?: () => number;
}

export interface DaemonServer {
  readonly server: http.Server;
  readonly wss: WebSocketServer;
  readonly store: DaemonStore;
  readonly stateMachine: SessionWaitStateMachine;
  readonly preWarmQueue: PreWarmQueue;
  readonly host: '127.0.0.1';
  start(): Promise<{ host: '127.0.0.1'; port: number; url: string; wsUrl: string }>;
  stop(): Promise<void>;
  broadcast(message: WsServerMessage): void;
  getPort(): number;
}

export function getDefaultPort(): number {
  const raw = process.env.CODEDRILL_PORT;
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) return parsed;
  }
  return 48210;
}

export function getDefaultUiDistDir(currentDir: string = __dirname): string {
  if (process.env.CODEDRILL_UI_DIST_DIR) {
    return process.env.CODEDRILL_UI_DIST_DIR;
  }
  const bundledUiDir = path.resolve(currentDir, 'ui');
  if (fs.existsSync(path.join(bundledUiDir, 'index.html'))) {
    return bundledUiDir;
  }
  return path.resolve(currentDir, '../../ui-canvas/dist');
}

export { createDemoDrill, createDemoDrillPack };

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function tryServeStatic(
  reqPath: string,
  uiDistDir: string,
  res: http.ServerResponse,
): boolean {
  const resolvedRoot = path.resolve(uiDistDir);
  const indexPath = path.join(resolvedRoot, 'index.html');
  if (!fs.existsSync(indexPath)) {
    return false;
  }

  let relative = decodeURIComponent(reqPath).replace(/^\/+/, '');
  if (!relative) relative = 'index.html';

  const targetPath = path.resolve(resolvedRoot, relative);
  if (!targetPath.startsWith(resolvedRoot)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }

  let fileToServe = targetPath;
  if (!fs.existsSync(fileToServe) || fs.statSync(fileToServe).isDirectory()) {
    // SPA fallback to index.html for routes without a file extension
    fileToServe = indexPath;
  }

  const ext = path.extname(fileToServe).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const content = fs.readFileSync(fileToServe);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': content.length,
  });
  res.end(content);
  return true;
}

export function createDaemonServer(options: DaemonServerOptions = {}): DaemonServer {
  const host = '127.0.0.1' as const;
  const configuredPort = options.port ?? getDefaultPort();
  const dbPath = options.dbPath ?? getDefaultDbPath();
  const warmupMs = options.warmupMs ?? getDefaultWarmupMs();
  const debounceMs = options.debounceMs ?? getDefaultDebounceMs();
  const uiDistDir = options.uiDistDir ?? getDefaultUiDistDir();
  const seedDemo = options.seedDemo ?? process.env.CODEDRILL_SEED_DEMO === '1';
  const startedAtMs = Date.now();

  const store = new DaemonStore(dbPath);
  if (seedDemo && store.getPendingDrillCount() === 0 && store.getComprehensionDebt('').totalDrillsCompleted === 0) {
    for (const demoDrill of createDemoDrillPack()) {
      store.saveDrill(demoDrill);
    }
  }
  const wss = new WebSocketServer({ noServer: true });

  const broadcast = (message: WsServerMessage): void => {
    const payload = JSON.stringify(message);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  const stateMachine = new SessionWaitStateMachine({
    store,
    warmupMs,
    emit: broadcast,
    now: options.now,
  });

  const preWarmQueue = new PreWarmQueue({
    store,
    debounceMs,
    pipeline: options.pipeline,
    onDrillStored: (workspacePath, drill) => {
      stateMachine.onDrillAvailable(workspacePath, drill);
    },
  });

  wss.on('connection', (ws: WebSocket) => {
    const active = stateMachine.getActiveSession();
    if (active) {
      const stateMsg: WsServerMessage = {
        type: 'STATE_UPDATE',
        session: active,
      };
      ws.send(JSON.stringify(stateMsg));

      if (
        active.state === 'DRILL_READY' &&
        active.pendingDrillId &&
        store.isDrillPlayable(active.pendingDrillId)
      ) {
        const drill = store.getDrillById(active.pendingDrillId);
        if (drill) {
          const showMsg: WsServerMessage = {
            type: 'SHOW_DRILL',
            sessionId: active.sessionId,
            drill,
            queueDepth: store.getPendingDrillCount(active.workspacePath),
          };
          ws.send(JSON.stringify(showMsg));
        }
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${host}:${configuredPort}`);
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    try {
      // GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          status: 'ok',
          version: '0.1.0',
          uptimeMs: Date.now() - startedAtMs,
          dbPath: store.dbPath,
          wsClients: wss.clients.size,
        });
        return;
      }

      // GET /api/state
      if (method === 'GET' && pathname === '/api/state') {
        const sessions = stateMachine.getAllSessions();
        const activeSession = stateMachine.getActiveSession();
        const workspace = url.searchParams.get('workspace') ?? activeSession?.workspacePath;
        const queueDepth = store.getPendingDrillCount(workspace || undefined);
        sendJson(res, 200, {
          sessions,
          activeSession,
          queueDepth,
        });
        return;
      }

      // POST /api/events
      if (method === 'POST' && pathname === '/api/events') {
        const body = await readJsonBody(req);
        const parsed = NormalizedAgentEventSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: 'Invalid NormalizedAgentEvent payload',
            issues: parsed.error.issues,
          });
          return;
        }

        const event = parsed.data;
        const sessionState = stateMachine.handleEvent(event);

        if (event.type === 'FILE_MUTATED' && event.metadata.filePath) {
          preWarmQueue.enqueue({
            workspacePath: event.workspacePath,
            filePath: event.metadata.filePath,
            commitOrTurnRef: event.eventId,
          });
        }

        sendJson(res, 202, {
          accepted: true,
          eventId: event.eventId,
          session: sessionState,
        });
        return;
      }

      // GET /api/drills/pending?workspace=...
      if (method === 'GET' && pathname === '/api/drills/pending') {
        const workspace = url.searchParams.get('workspace') ?? undefined;
        const drill = store.getNextPendingDrill(workspace);
        const queueDepth = store.getPendingDrillCount(workspace);
        sendJson(res, 200, {
          drill,
          queueDepth,
        });
        return;
      }

      // POST /api/demo/seed (seed 4 diverse non-MCQ demo drills; pass ?force=1 to reset completed demo drills)
      if (method === 'POST' && pathname === '/api/demo/seed') {
        const rawBody = (await readJsonBody(req)) as Record<string, unknown>;
        const workspacePath =
          typeof rawBody.workspacePath === 'string' && rawBody.workspacePath.length > 0
            ? rawBody.workspacePath
            : process.cwd();
        const force =
          url.searchParams.get('force') === '1' ||
          url.searchParams.get('force') === 'true' ||
          rawBody.force === true;
        const demoDrills = createDemoDrillPack(workspacePath);
        const nowMs = Date.now();
        for (let i = 0; i < demoDrills.length; i++) {
          store.saveDrill(demoDrills[i], nowMs + i, { resetStatus: force });
        }
        if (demoDrills[0]) {
          stateMachine.onDrillAvailable(demoDrills[0].workspacePath, demoDrills[0]);
        }
        sendJson(res, 201, {
          seeded: true,
          count: demoDrills.length,
          drill: demoDrills[0],
          drills: demoDrills,
        });
        return;
      }

      // GET /api/summary/diffs?workspace=...
      if (method === 'GET' && pathname === '/api/summary/diffs') {
        const activeSession = stateMachine.getActiveSession();
        const workspace = url.searchParams.get('workspace') ?? activeSession?.workspacePath ?? '';
        const mutatedFiles = stateMachine
          .getAllSessions()
          .flatMap((s) => s.mutatedFiles);
        const summary = buildDiffSummaryDiagram({
          workspacePath: workspace,
          store,
          mutatedFiles,
        });
        sendJson(res, 200, summary);
        return;
      }

      // POST /api/drills (seed/ingest a drill directly)
      if (method === 'POST' && pathname === '/api/drills') {
        const body = await readJsonBody(req);
        const parsed = MicroDrillSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: 'Invalid MicroDrill payload',
            issues: parsed.error.issues,
          });
          return;
        }
        store.saveDrill(parsed.data);
        stateMachine.onDrillAvailable(parsed.data.workspacePath, parsed.data);
        sendJson(res, 201, { saved: true, drill: parsed.data });
        return;
      }

      // POST /api/drills/:id/result
      const resultMatch = pathname.match(/^\/api\/drills\/([^/]+)\/result$/);
      if (method === 'POST' && resultMatch) {
        const drillId = decodeURIComponent(resultMatch[1]);
        const existingDrill = store.getDrillById(drillId);
        if (!existingDrill) {
          sendJson(res, 404, { error: `Drill not found: ${drillId}` });
          return;
        }

        const rawBody = (await readJsonBody(req)) as Record<string, unknown>;
        const normalizedBody = {
          ...rawBody,
          drillId,
          workspacePath:
            typeof rawBody.workspacePath === 'string' && rawBody.workspacePath.length > 0
              ? rawBody.workspacePath
              : existingDrill.workspacePath,
          durationMs:
            typeof rawBody.durationMs === 'number'
              ? rawBody.durationMs
              : typeof rawBody.elapsedMs === 'number'
                ? rawBody.elapsedMs
                : 0,
        };

        const parsed = DrillResultSubmissionSchema.safeParse(normalizedBody);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: 'Invalid DrillResultSubmission payload',
            issues: parsed.error.issues,
          });
          return;
        }

        const submission = parsed.data;
        const result = store.recordAttempt({
          drillId: submission.drillId,
          workspacePath: submission.workspacePath,
          correct: submission.correct,
          elapsedMs: submission.durationMs,
          skipped: submission.skipped,
          answeredAtMs: submission.answeredAtMs,
        });

        if (!result) {
          sendJson(res, 404, { error: `Drill not found: ${drillId}` });
          return;
        }

        stateMachine.onDrillCompleted(drillId);
        broadcast({
          type: 'DRILL_RECORDED',
          drillId,
          correct: result.attempt.correct,
          streak: result.streak,
          debtSummary: result.debtSummary,
        });

        sendJson(res, 200, {
          recorded: true,
          drillId,
          sm2: result.sm2,
          streak: result.streak,
          debtSummary: result.debtSummary,
        });
        return;
      }

      // GET /api/debt?workspace=...
      if (method === 'GET' && pathname === '/api/debt') {
        const workspace = url.searchParams.get('workspace') ?? '';
        const summary = store.getComprehensionDebt(workspace);
        sendJson(res, 200, summary);
        return;
      }

      // Unknown /api/* route
      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
        return;
      }

      // Static UI canvas serving
      if (method === 'GET') {
        if (tryServeStatic(pathname, uiDistDir, res)) {
          return;
        }
        if (pathname === '/' || pathname === '/index.html') {
          const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>CodeDrill Daemon</title></head>
<body style="font-family:system-ui,sans-serif;padding:2rem;background:#0f172a;color:#e2e8f0">
  <h1>CodeDrill Daemon</h1>
  <p>Listening on <code>http://${host}:${getPort()}</code> (WebSocket: <code>ws://${host}:${getPort()}/ws</code>).</p>
  <p>UI Canvas bundle not found at <code>${uiDistDir}</code>. Build <code>@codedrill/ui-canvas</code> to serve the interactive UI here.</p>
</body>
</html>`;
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': Buffer.byteLength(html),
          });
          res.end(html);
          return;
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      if (err instanceof Error && err.message === 'INVALID_JSON') {
        sendJson(res, 400, { error: 'Malformed JSON body' });
        return;
      }
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Payload too large' });
        return;
      }
      sendJson(res, 500, {
        error: 'Internal server error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', `http://${host}`);
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  const getPort = (): number => {
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      return addr.port;
    }
    return configuredPort;
  };

  return {
    server,
    wss,
    store,
    stateMachine,
    preWarmQueue,
    host,
    getPort,
    broadcast,
    start(): Promise<{ host: '127.0.0.1'; port: number; url: string; wsUrl: string }> {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(configuredPort, host, () => {
          server.off('error', reject);
          const actualPort = getPort();
          resolve({
            host,
            port: actualPort,
            url: `http://${host}:${actualPort}`,
            wsUrl: `ws://${host}:${actualPort}/ws`,
          });
        });
      });
    },
    async stop(): Promise<void> {
      preWarmQueue.dispose();
      stateMachine.dispose();
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
      store.close();
    },
  };
}
