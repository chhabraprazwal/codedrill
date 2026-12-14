import { describe, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  CANVAS_MIME_TYPE,
  CANVAS_RESOURCE_URI,
  createCodeDrillMcpServer,
  ensureDaemonRunning,
  TOOL_DEFINITIONS,
} from './index.js';

async function createConnectedPair(fetchImpl: typeof fetch) {
  const server = createCodeDrillMcpServer({
    daemonUrl: 'http://127.0.0.1:48210',
    fetchImpl,
  });
  const client = new Client({ name: 'test-client', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { server, client };
}

describe('@codedrill/mcp-server', () => {
  it('exposes the 5 tools with Antigravity MCP App metadata on get_pending_drill', async () => {
    const { client } = await createConnectedPair(vi.fn() as unknown as typeof fetch);
    const { tools } = await client.listTools();

    const names = tools.map((t) => t.name);
    expect(names).toEqual([
      'get_pending_drill',
      'get_comprehension_debt_summary',
      'record_drill_result',
      'get_diff_summary',
      'seed_demo_pack',
    ]);

    const pendingTool = TOOL_DEFINITIONS.find((t) => t.name === 'get_pending_drill');
    expect(pendingTool?._meta?.ui.resourceUri).toBe(CANVAS_RESOURCE_URI);
    expect(pendingTool?._meta?.['com.google.antigravity/ui'].entrypoints.length).toBe(2);
  });

  it('serves ui://codedrill/canvas as text/html;profile=mcp-app with CSP connectDomains', async () => {
    const { client } = await createConnectedPair(vi.fn() as unknown as typeof fetch);
    const { resources } = await client.listResources();
    expect(resources).toHaveLength(1);
    expect(resources[0].uri).toBe(CANVAS_RESOURCE_URI);
    expect(resources[0].mimeType).toBe(CANVAS_MIME_TYPE);

    const read = await client.readResource({ uri: CANVAS_RESOURCE_URI });
    expect(read.contents).toHaveLength(1);
    expect(read.contents[0].mimeType).toBe(CANVAS_MIME_TYPE);
    expect('text' in read.contents[0] && read.contents[0].text).toContain('<!doctype html>');
    const meta = (read.contents[0] as { _meta?: { ui?: { csp?: { connectDomains?: string[] } } } })._meta;
    expect(meta?.ui?.csp?.connectDomains).toEqual([
      'http://127.0.0.1:48210',
      'ws://127.0.0.1:48210',
    ]);
  });

  it('fetches enriched pending drill snapshot, diff summary, debt summary, seeds demo pack, and records results', async () => {
    const sampleDrill = {
      id: 'drill-1',
      type: 'execution_tracer',
      workspacePath: '/repo',
      filePath: 'src/a.ts',
      commitOrTurnRef: 'turn-1',
      riskScore: 85,
      estimatedSeconds: 30,
      conceptTag: 'async',
      title: 'Trace A',
      prompt: 'What returns?',
      inputDescription: 'x = 1',
      codeSnippet: { language: 'typescript', startLine: 1, lines: ['return x + 1;'] },
      options: ['1', '2'],
      correctOptionIndex: 1,
      explanation: '1 + 1 is 2.',
    };

    const sampleDiffDiagram = {
      workspacePath: '/repo',
      generatedAtMs: 1700000000000,
      totals: { added: 1, updated: 1, deleted: 0, filesChanged: 2 },
      nodes: [
        {
          id: 'n1',
          label: 'a.ts',
          filePath: 'src/a.ts',
          changeKind: 'added',
          linesAdded: 12,
          linesDeleted: 0,
          summary: 'Added a.ts',
          layer: 'core',
        },
      ],
      edges: [],
    };

    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/drills/pending')) {
        return new Response(
          JSON.stringify({ drill: sampleDrill, queueDepth: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/state')) {
        return new Response(
          JSON.stringify({
            sessions: [],
            activeSession: {
              sessionId: 'sess-1',
              workspacePath: '/repo',
              source: 'antigravity',
              state: 'DRILL_READY',
              lastEventAtMs: 1700000000000,
              completedDuringDrill: false,
              mutatedFiles: ['src/a.ts'],
            },
            queueDepth: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/summary/diffs')) {
        return new Response(JSON.stringify(sampleDiffDiagram), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/debt')) {
        return new Response(
          JSON.stringify({
            workspacePath: '/repo',
            totalDrillsCompleted: 5,
            correctCount: 4,
            accuracyRate: 0.8,
            currentStreak: 3,
            pendingDrillCount: 2,
            highRiskUnreviewedCount: 1,
            overallDebtScore: 25,
            items: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/demo/seed')) {
        return new Response(
          JSON.stringify({ seeded: true, count: 4, drill: sampleDrill }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/drills/drill-1/result')) {
        return new Response(JSON.stringify({ ok: true, streak: 4 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const { client } = await createConnectedPair(mockFetch as unknown as typeof fetch);

    const pendingRes = await client.callTool({ name: 'get_pending_drill', arguments: {} });
    expect(pendingRes.isError).toBeFalsy();
    const pendingSc = pendingRes.structuredContent as {
      daemonOnline: boolean;
      drill: { id: string };
      sessionState: { state: string };
      diffDiagram: { totals: { filesChanged: number } };
      debtSummary: { overallDebtScore: number };
    };
    expect(pendingSc.daemonOnline).toBe(true);
    expect(pendingSc.drill.id).toBe('drill-1');
    expect(pendingSc.sessionState.state).toBe('DRILL_READY');
    expect(pendingSc.diffDiagram.totals.filesChanged).toBe(2);
    expect(pendingSc.debtSummary.overallDebtScore).toBe(25);

    const diffRes = await client.callTool({ name: 'get_diff_summary', arguments: {} });
    expect(diffRes.isError).toBeFalsy();
    expect(
      (diffRes.structuredContent as { diffDiagram: { totals: { added: number } } }).diffDiagram
        .totals.added,
    ).toBe(1);

    const seedRes = await client.callTool({ name: 'seed_demo_pack', arguments: {} });
    expect(seedRes.isError).toBeFalsy();
    expect((seedRes.structuredContent as { seeded: boolean; queueDepth: number }).seeded).toBe(true);
    expect((seedRes.structuredContent as { queueDepth: number }).queueDepth).toBe(2);

    const debtRes = await client.callTool({ name: 'get_comprehension_debt_summary', arguments: {} });
    expect(debtRes.isError).toBeFalsy();
    expect(
      (debtRes.structuredContent as { debtSummary: { overallDebtScore: number } }).debtSummary
        .overallDebtScore,
    ).toBe(25);

    const recordRes = await client.callTool({
      name: 'record_drill_result',
      arguments: {
        drillId: 'drill-1',
        workspacePath: '/repo',
        correct: true,
        durationMs: 4200,
        selectedAnswer: 1,
      },
    });
    expect(recordRes.isError).toBeFalsy();
    expect((recordRes.structuredContent as { recorded: boolean }).recorded).toBe(true);
  });

  it('ensureDaemonRunning skips when CODEDRILL_AUTO_START=0 and short-circuits when healthy', async () => {
    const prev = process.env.CODEDRILL_AUTO_START;
    try {
      process.env.CODEDRILL_AUTO_START = '0';
      const skipped = await ensureDaemonRunning({
        daemonUrl: 'http://127.0.0.1:48210',
        fetchImpl: vi.fn() as unknown as typeof fetch,
      });
      expect(skipped).toBe(false);

      delete process.env.CODEDRILL_AUTO_START;
      const healthyFetch = vi.fn(async () => new Response('{"status":"ok"}', { status: 200 }));
      const healthy = await ensureDaemonRunning({
        daemonUrl: 'http://127.0.0.1:48210',
        fetchImpl: healthyFetch as unknown as typeof fetch,
      });
      expect(healthy).toBe(true);
      expect(healthyFetch).toHaveBeenCalledTimes(1);
    } finally {
      if (prev === undefined) delete process.env.CODEDRILL_AUTO_START;
      else process.env.CODEDRILL_AUTO_START = prev;
    }
  });
});
