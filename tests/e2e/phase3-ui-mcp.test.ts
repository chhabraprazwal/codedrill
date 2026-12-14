import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDaemonServer, type DaemonServer } from '@codedrill/daemon';
import {
  CANVAS_MIME_TYPE,
  CANVAS_RESOURCE_URI,
  TOOL_DEFINITIONS,
  createCodeDrillMcpServer,
  loadCanvasHtml,
} from '@codedrill/mcp-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { MicroDrill } from '@codedrill/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIST_INDEX = path.resolve(__dirname, '../../packages/ui-canvas/dist/index.html');
const WORKSPACE = 'c:/Users/prazw/explorations/codedrill';

const SAMPLE_DRILL: MicroDrill = {
  id: 'drill-mcp-e2e-1',
  type: 'invariant_hunter',
  workspacePath: WORKSPACE,
  filePath: 'src/auth/tenantMiddleware.ts',
  symbolName: 'requireTenantAccess',
  commitOrTurnRef: 'turn-mcp-1',
  riskScore: 88,
  estimatedSeconds: 30,
  conceptTag: 'sql_auth',
  title: 'Check tenant auth invariant',
  codeSnippet: {
    language: 'typescript',
    startLine: 18,
    lines: [
      'export async function requireTenantAccess(req: AuthRequest, db: SqlClient) {',
      '  const token = req.headers.authorization?.replace("Bearer ", "");',
      '  if (!token) throw new UnauthorizedError("Missing bearer token");',
      '  const claims = await verifyJwt(token);',
      '  return claims.role === "admin";',
      '}',
    ],
    highlightedLines: [20, 21],
  },
  prompt: 'Select the line that violates the tenant isolation invariant, or choose Invariant Holds.',
  selectableLines: [19, 20, 21, 22],
  allowNoDefectOption: true,
  correctLine: 'NO_DEFECT',
  explanation: 'Missing tokens throw immediately and JWT verification runs before inspecting the admin role.',
};

describe('Phase 3 Gate (UI Canvas & MCP Server): serving UI + MCP tools/resources e2e', () => {
  let tmpDir: string;
  let daemon: DaemonServer;
  let baseUrl: string;
  let mcpClient: Client;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-ui-mcp-e2e-'));
    const dbPath = path.join(tmpDir, 'state.db');

    daemon = createDaemonServer({
      port: 0,
      dbPath,
      warmupMs: 50,
      debounceMs: 20,
    });
    const started = await daemon.start();
    baseUrl = started.url;

    // Seed a pending drill in the real daemon
    const postRes = await fetch(`${baseUrl}/api/drills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(SAMPLE_DRILL),
    });
    expect(postRes.status).toBe(201);

    // Connect an MCP client to the real CodeDrill MCP server backed by the running daemon
    const mcpServer = createCodeDrillMcpServer({
      daemonUrl: baseUrl,
      canvasHtmlPath: UI_DIST_INDEX,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    mcpClient = new Client({ name: 'codedrill-e2e-verifier', version: '0.1.0' });
    await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);
  });

  afterAll(async () => {
    await mcpClient.close();
    await daemon.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ui-canvas dist exists and daemon serves it at http://127.0.0.1:<port>/', async () => {
    expect(fs.existsSync(UI_DIST_INDEX)).toBe(true);
    const builtHtml = loadCanvasHtml(UI_DIST_INDEX);
    expect(builtHtml).toContain('<!doctype html>');
    expect(builtHtml).not.toContain('CodeDrill Canvas Not Built');

    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<div id="root">');
  });

  it('mcp-server exposes all 5 tool definitions and ui://codedrill/canvas resource with CSP connectDomains', async () => {
    const toolsRes = await mcpClient.listTools();
    const names = toolsRes.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'get_comprehension_debt_summary',
      'get_diff_summary',
      'get_pending_drill',
      'record_drill_result',
      'seed_demo_pack',
    ]);

    const pendingTool = TOOL_DEFINITIONS.find((t) => t.name === 'get_pending_drill');
    expect(pendingTool?._meta?.ui?.resourceUri).toBe(CANVAS_RESOURCE_URI);

    const resourcesRes = await mcpClient.listResources();
    expect(resourcesRes.resources.some((r) => r.uri === CANVAS_RESOURCE_URI)).toBe(true);

    const readRes = await mcpClient.readResource({ uri: CANVAS_RESOURCE_URI });
    expect(readRes.contents.length).toBeGreaterThan(0);
    const first = readRes.contents[0] as {
      mimeType?: string;
      text?: string;
      _meta?: { ui?: { csp?: { connectDomains?: string[] } } };
    };
    expect(first.mimeType).toBe(CANVAS_MIME_TYPE);
    expect(first.text).toContain('<!doctype html>');
    const connectDomains = first._meta?.ui?.csp?.connectDomains ?? [];
    expect(connectDomains).toContain(baseUrl);
    expect(connectDomains).toContain(baseUrl.replace(/^http/, 'ws'));
  });

  it('mcp-server tools round-trip against the live daemon (pending drill -> record result -> debt summary)', async () => {
    const pending = await mcpClient.callTool({
      name: 'get_pending_drill',
      arguments: { workspace: WORKSPACE },
    });
    expect(pending.isError).not.toBe(true);
    const pendingStruct = pending.structuredContent as {
      daemonOnline?: boolean;
      drill?: MicroDrill | null;
    };
    expect(pendingStruct?.daemonOnline).toBe(true);
    expect(pendingStruct?.drill?.id).toBe(SAMPLE_DRILL.id);

    const recorded = await mcpClient.callTool({
      name: 'record_drill_result',
      arguments: {
        drillId: SAMPLE_DRILL.id,
        workspacePath: WORKSPACE,
        correct: true,
        durationMs: 2500,
        selectedAnswer: 'NO_DEFECT',
      },
    });
    expect(recorded.isError).not.toBe(true);
    const recStruct = recorded.structuredContent as { recorded?: boolean };
    expect(recStruct?.recorded).toBe(true);

    const debt = await mcpClient.callTool({
      name: 'get_comprehension_debt_summary',
      arguments: { workspace: WORKSPACE },
    });
    expect(debt.isError).not.toBe(true);
    const debtStruct = debt.structuredContent as {
      daemonOnline?: boolean;
      debtSummary?: { totalDrillsCompleted: number; correctCount: number };
    };
    expect(debtStruct?.daemonOnline).toBe(true);
    expect(debtStruct?.debtSummary?.totalDrillsCompleted).toBe(1);
    expect(debtStruct?.debtSummary?.correctCount).toBe(1);

    const diffRes = await mcpClient.callTool({
      name: 'get_diff_summary',
      arguments: { workspace: WORKSPACE },
    });
    expect(diffRes.isError).not.toBe(true);
    const diffStruct = diffRes.structuredContent as {
      daemonOnline?: boolean;
      diffDiagram?: { nodes: unknown[] } | null;
    };
    expect(diffStruct?.daemonOnline).toBe(true);
    expect(diffStruct?.diffDiagram?.nodes.length).toBeGreaterThan(0);

    const seedRes = await mcpClient.callTool({
      name: 'seed_demo_pack',
      arguments: {},
    });
    expect(seedRes.isError).not.toBe(true);
    const seedStruct = seedRes.structuredContent as {
      daemonOnline?: boolean;
      drill?: MicroDrill | null;
      queueDepth?: number;
    };
    expect(seedStruct?.daemonOnline).toBe(true);
    expect(seedStruct?.drill).not.toBeNull();
    expect((seedStruct?.queueDepth ?? 0)).toBeGreaterThanOrEqual(4);
  });
});
