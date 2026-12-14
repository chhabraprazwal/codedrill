import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  DrillResultSubmissionSchema,
  type ComprehensionDebtSummary,
  type DiffSummaryDiagram,
  type MicroDrill,
  type SessionWaitState,
} from '@codedrill/shared';

export const CANVAS_RESOURCE_URI = 'ui://codedrill/canvas';
export const CANVAS_MIME_TYPE = 'text/html;profile=mcp-app';
export const DEFAULT_DAEMON_URL = 'http://127.0.0.1:48210';

export interface CodeDrillMcpOptions {
  daemonUrl?: string;
  canvasHtmlPath?: string;
  fetchImpl?: typeof fetch;
  autoStartDaemon?: boolean;
  daemonScriptPath?: string;
}

export interface EnsureDaemonOptions {
  daemonUrl?: string;
  fetchImpl?: typeof fetch;
  daemonScriptPath?: string;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export function getDaemonOrigins(daemonUrl: string): { httpOrigin: string; wsOrigin: string } {
  try {
    const parsed = new URL(daemonUrl);
    const httpOrigin = parsed.origin;
    const wsOrigin = httpOrigin.replace(/^http/i, 'ws');
    return { httpOrigin, wsOrigin };
  } catch {
    const clean = daemonUrl.replace(/\/+$/, '');
    return { httpOrigin: clean, wsOrigin: clean.replace(/^http/i, 'ws') };
  }
}

export function resolveDefaultCanvasHtmlPath(): string {
  if (process.env.CODEDRILL_CANVAS_HTML) {
    return process.env.CODEDRILL_CANVAS_HTML;
  }
  const bundledPath = resolve(__dirname, 'ui/index.html');
  if (existsSync(bundledPath)) {
    return bundledPath;
  }
  return resolve(__dirname, '../../ui-canvas/dist/index.html');
}

export function resolveDaemonScriptPath(customPath?: string): string | null {
  if (customPath && existsSync(customPath)) {
    return customPath;
  }
  const bundledSibling = resolve(__dirname, 'daemon.mjs');
  if (existsSync(bundledSibling)) {
    return bundledSibling;
  }
  const monorepoCli = resolve(__dirname, '../../daemon/dist/cli.js');
  if (existsSync(monorepoCli)) {
    return monorepoCli;
  }
  return null;
}

async function isDaemonHealthy(daemonUrl: string, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${daemonUrl}/api/health`, {
      signal: AbortSignal.timeout(300),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensureDaemonRunning(options: EnsureDaemonOptions = {}): Promise<boolean> {
  if (process.env.CODEDRILL_AUTO_START === '0') {
    return false;
  }

  const daemonUrl = (options.daemonUrl ?? process.env.CODEDRILL_DAEMON_URL ?? DEFAULT_DAEMON_URL).replace(
    /\/+$/,
    '',
  );
  const fetchImpl = options.fetchImpl ?? fetch;

  if (await isDaemonHealthy(daemonUrl, fetchImpl)) {
    return true;
  }

  const scriptPath = resolveDaemonScriptPath(options.daemonScriptPath);
  if (!scriptPath) {
    return false;
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  try {
    const parsed = new URL(daemonUrl);
    if (parsed.port) {
      env.CODEDRILL_PORT = parsed.port;
    }
  } catch {
    // Ignore invalid URL
  }

  try {
    const child = spawn(process.execPath, [scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env,
    });
    child.unref();
  } catch {
    return false;
  }

  const timeoutMs = options.pollTimeoutMs ?? 2000;
  const intervalMs = options.pollIntervalMs ?? 100;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await isDaemonHealthy(daemonUrl, fetchImpl)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  return isDaemonHealthy(daemonUrl, fetchImpl);
}

export function loadCanvasHtml(customPath?: string): string {
  const target = customPath ?? resolveDefaultCanvasHtmlPath();
  if (existsSync(target)) {
    return readFileSync(target, 'utf-8');
  }
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>CodeDrill</title></head>
  <body style="font-family:system-ui,sans-serif;background:#0b0f17;color:#e5e7eb;padding:24px;">
    <h2>CodeDrill Canvas Not Built</h2>
    <p>Run <code>npm run build --workspace=@codedrill/ui-canvas</code> to generate the interactive canvas.</p>
  </body>
</html>`;
}

export const TOOL_DEFINITIONS = [
  {
    name: 'get_pending_drill',
    description:
      'Fetch the highest-risk pending micro-drill and live workspace snapshot from the local CodeDrill daemon and open the interactive CodeDrill canvas.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        workspace: {
          type: 'string',
          description: 'Optional workspace root path to filter pending drills.',
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: {
        resourceUri: CANVAS_RESOURCE_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'CodeDrill', hideFloatingComposer: true },
          { type: 'global', title: 'CodeDrill' },
        ],
      },
    },
  },
  {
    name: 'get_comprehension_debt_summary',
    description:
      'Fetch the private Comprehension Debt Map (mastery %, streak, and unreviewed high-risk files) from the local CodeDrill daemon.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        workspace: {
          type: 'string',
          description: 'Optional workspace root path to scope the debt summary.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'record_drill_result',
    description:
      'Submit a completed micro-drill result to the local CodeDrill daemon to update mastery stats and SM-2 spaced repetition schedule.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        drillId: { type: 'string', description: 'ID of the completed drill.' },
        workspacePath: { type: 'string', description: 'Workspace path associated with the drill.' },
        correct: { type: 'boolean', description: 'Whether the user answered correctly.' },
        durationMs: { type: 'number', description: 'Time spent on the drill in milliseconds.' },
        selectedAnswer: { description: 'The user answer payload.' },
        sessionId: { type: 'string', description: 'Optional agent session ID.' },
        skipped: { type: 'boolean', description: 'Whether the drill was skipped.' },
      },
      required: ['drillId', 'workspacePath', 'correct', 'durationMs'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_diff_summary',
    description:
      'Fetch the color-coded Workspace Diff Architecture Diagram (added/updated/deleted nodes and edges) from the local CodeDrill daemon.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        workspace: {
          type: 'string',
          description: 'Optional workspace root path to scope the diff diagram.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'seed_demo_pack',
    description:
      'Reset and seed a fresh demo pack of interactive micro-drills in the local CodeDrill daemon and return the next pending drill.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        workspace: {
          type: 'string',
          description: 'Optional workspace root path.',
        },
      },
      additionalProperties: false,
    },
  },
];

async function safeFetchJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status} ${res.statusText}` };
    }
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Daemon unreachable',
    };
  }
}

export function createCodeDrillMcpServer(options: CodeDrillMcpOptions = {}): Server {
  const daemonUrl = (options.daemonUrl ?? process.env.CODEDRILL_DAEMON_URL ?? DEFAULT_DAEMON_URL).replace(
    /\/+$/,
    '',
  );
  const { httpOrigin: daemonHttpOrigin, wsOrigin: daemonWsOrigin } = getDaemonOrigins(daemonUrl);
  const resourceUiMeta = {
    ui: {
      prefersBorder: false,
      csp: {
        connectDomains: [daemonHttpOrigin, daemonWsOrigin],
      },
    },
  };
  const fetchImpl = options.fetchImpl ?? fetch;
  const shouldAutoStart =
    options.autoStartDaemon ?? (options.fetchImpl === undefined && process.env.CODEDRILL_AUTO_START !== '0');

  const maybeEnsureDaemon = async () => {
    if (!shouldAutoStart) return;
    await ensureDaemonRunning({
      daemonUrl,
      fetchImpl,
      daemonScriptPath: options.daemonScriptPath,
    });
  };

  const server = new Server(
    {
      name: 'codedrill-mcp',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        {
          uri: CANVAS_RESOURCE_URI,
          name: 'CodeDrill Interactive Canvas',
          description: 'Zero-typing interactive micro-drill canvas and Comprehension Debt Map.',
          mimeType: CANVAS_MIME_TYPE,
          _meta: resourceUiMeta,
        },
      ],
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== CANVAS_RESOURCE_URI) {
      throw new Error(`Unknown resource URI: ${request.params.uri}`);
    }
    const html = loadCanvasHtml(options.canvasHtmlPath);
    return {
      contents: [
        {
          uri: CANVAS_RESOURCE_URI,
          mimeType: CANVAS_MIME_TYPE,
          text: html,
          _meta: resourceUiMeta,
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: TOOL_DEFINITIONS,
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args = (rawArgs ?? {}) as Record<string, unknown>;

    if (name === 'get_pending_drill') {
      await maybeEnsureDaemon();
      const workspace = typeof args.workspace === 'string' ? args.workspace : undefined;
      const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
      const [drillRes, debtRes, stateRes, diffRes] = await Promise.all([
        safeFetchJson<{ drill?: MicroDrill | null; queueDepth?: number }>(
          fetchImpl,
          `${daemonUrl}/api/drills/pending${qs}`,
        ),
        safeFetchJson<ComprehensionDebtSummary>(fetchImpl, `${daemonUrl}/api/debt${qs}`),
        safeFetchJson<{ activeSession?: SessionWaitState | null; queueDepth?: number }>(
          fetchImpl,
          `${daemonUrl}/api/state${qs}`,
        ),
        safeFetchJson<DiffSummaryDiagram>(fetchImpl, `${daemonUrl}/api/summary/diffs${qs}`),
      ]);

      const daemonOnline = drillRes.ok || debtRes.ok || stateRes.ok || diffRes.ok;
      const drill = drillRes.ok ? (drillRes.data.drill ?? null) : null;
      const queueDepth = drillRes.ok ? (drillRes.data.queueDepth ?? (drill ? 1 : 0)) : 0;
      const debtSummary = debtRes.ok ? debtRes.data : null;
      const sessionState = stateRes.ok ? (stateRes.data.activeSession ?? null) : null;
      const diffDiagram = diffRes.ok ? diffRes.data : null;

      const summaryText = !daemonOnline
        ? `CodeDrill daemon is offline at ${daemonUrl}. Opening interactive demo canvas.`
        : drill
          ? `Pending drill ready: "${drill.title}" (${drill.type}, risk ${drill.riskScore}, file ${drill.filePath}).`
          : 'No pending drills in queue. Codebase comprehension is up to date.';

      return {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: {
          daemonOnline,
          drill,
          queueDepth,
          sessionState,
          debtSummary,
          diffDiagram,
        },
      };
    }

    if (name === 'get_comprehension_debt_summary') {
      await maybeEnsureDaemon();
      const workspace = typeof args.workspace === 'string' ? args.workspace : undefined;
      const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
      const res = await safeFetchJson<ComprehensionDebtSummary>(
        fetchImpl,
        `${daemonUrl}/api/debt${qs}`,
      );

      if (!res.ok) {
        return {
          content: [
            {
              type: 'text',
              text: `CodeDrill daemon unreachable at ${daemonUrl}: ${res.error}`,
            },
          ],
          structuredContent: {
            debtSummary: null,
            daemonOnline: false,
            error: res.error,
          },
        };
      }

      const d = res.data;
      const pct = Math.round(d.accuracyRate * 100);
      return {
        content: [
          {
            type: 'text',
            text: `Comprehension Debt (${d.workspacePath}): debt score ${Math.round(d.overallDebtScore)}/100, mastery ${pct}% (${d.correctCount}/${d.totalDrillsCompleted}), streak ${d.currentStreak}, high-risk unreviewed ${d.highRiskUnreviewedCount}, pending drills ${d.pendingDrillCount}.`,
          },
        ],
        structuredContent: {
          debtSummary: d,
          daemonOnline: true,
        },
      };
    }

    if (name === 'get_diff_summary') {
      await maybeEnsureDaemon();
      const workspace = typeof args.workspace === 'string' ? args.workspace : undefined;
      const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
      const res = await safeFetchJson<DiffSummaryDiagram>(
        fetchImpl,
        `${daemonUrl}/api/summary/diffs${qs}`,
      );

      if (!res.ok) {
        return {
          content: [
            {
              type: 'text',
              text: `CodeDrill daemon unreachable at ${daemonUrl}: ${res.error}`,
            },
          ],
          structuredContent: {
            diffDiagram: null,
            daemonOnline: false,
            error: res.error,
          },
        };
      }

      const diag = res.data;
      return {
        content: [
          {
            type: 'text',
            text: `Diff Summary (${diag.workspacePath}): ${diag.totals.filesChanged} files changed (+${diag.totals.added} added, ~${diag.totals.updated} updated, -${diag.totals.deleted} deleted).`,
          },
        ],
        structuredContent: {
          diffDiagram: diag,
          daemonOnline: true,
        },
      };
    }

    if (name === 'seed_demo_pack') {
      await maybeEnsureDaemon();
      const workspace = typeof args.workspace === 'string' ? args.workspace : undefined;
      const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
      const seedRes = await safeFetchJson<{
        seeded?: boolean;
        count?: number;
        drill?: MicroDrill | null;
      }>(fetchImpl, `${daemonUrl}/api/demo/seed?force=1`, {
        method: 'POST',
      });

      if (!seedRes.ok) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to seed demo pack on daemon: ${seedRes.error}`,
            },
          ],
          structuredContent: {
            seeded: false,
            drill: null,
            queueDepth: 0,
            daemonOnline: false,
            error: seedRes.error,
          },
        };
      }

      const pendingRes = await safeFetchJson<{ drill?: MicroDrill | null; queueDepth?: number }>(
        fetchImpl,
        `${daemonUrl}/api/drills/pending${qs}`,
      );
      const drill = pendingRes.ok
        ? (pendingRes.data.drill ?? seedRes.data.drill ?? null)
        : (seedRes.data.drill ?? null);
      const queueDepth = pendingRes.ok
        ? (pendingRes.data.queueDepth ?? seedRes.data.count ?? (drill ? 1 : 0))
        : (seedRes.data.count ?? (drill ? 1 : 0));

      return {
        content: [
          {
            type: 'text',
            text: `Seeded fresh demo pack (${queueDepth} pending drills).`,
          },
        ],
        structuredContent: {
          seeded: true,
          drill,
          queueDepth,
          daemonOnline: true,
        },
      };
    }

    if (name === 'record_drill_result') {
      await maybeEnsureDaemon();
      const parsed = DrillResultSubmissionSchema.safeParse({
        drillId: args.drillId,
        sessionId: args.sessionId,
        workspacePath: args.workspacePath,
        correct: args.correct,
        durationMs: args.durationMs,
        selectedAnswer: args.selectedAnswer ?? null,
        skipped: args.skipped ?? false,
        answeredAtMs: Date.now(),
      });

      if (!parsed.success) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Invalid drill result submission: ${parsed.error.message}`,
            },
          ],
        };
      }

      const submission = parsed.data;
      const res = await safeFetchJson<Record<string, unknown>>(
        fetchImpl,
        `${daemonUrl}/api/drills/${encodeURIComponent(submission.drillId)}/result`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submission),
        },
      );

      if (!res.ok) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to record drill result on daemon: ${res.error}`,
            },
          ],
          structuredContent: {
            recorded: false,
            error: res.error,
          },
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `Recorded drill ${submission.drillId} (${submission.correct ? 'correct' : 'incorrect'} in ${submission.durationMs}ms).`,
          },
        ],
        structuredContent: {
          recorded: true,
          result: res.data,
        },
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  });

  return server;
}
