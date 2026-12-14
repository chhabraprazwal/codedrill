import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDaemonServer, type DaemonServer } from '@codedrill/daemon';
import {
  ComprehensionDebtSummarySchema,
  DiffSummaryDiagramSchema,
  WsServerMessageSchema,
  type MicroDrill,
  type WsServerMessage,
} from '@codedrill/shared';

function makeSampleDrill(workspacePath: string, filePath: string, id = 'drill-e2e-001'): MicroDrill {
  return {
    id,
    type: 'execution_tracer',
    workspacePath,
    filePath,
    symbolName: 'flushRetryQueue',
    commitOrTurnRef: 'turn-1',
    riskScore: 82,
    estimatedSeconds: 30,
    conceptTag: 'async_concurrency',
    title: 'Trace retry queue partial failure',
    codeSnippet: {
      language: 'typescript',
      startLine: 10,
      lines: [
        'export async function flushRetryQueue(jobs: PaymentJob[]): Promise<number> {',
        '  let succeeded = 0;',
        '  const results = await Promise.allSettled(',
        '    jobs.map(async (job) => {',
        '      if (job.attempts >= 3) throw new Error("Max retries");',
        '      await chargeCustomer(job.id, job.amountCents);',
        '      succeeded += 1;',
        '    }),',
        '  );',
        '  return succeeded;',
        '}',
      ],
      highlightedLines: [12, 14],
    },
    prompt: 'What does flushRetryQueue return when 1 of 3 jobs has attempts === 3?',
    inputDescription: 'jobs = [{attempts:0}, {attempts:3}, {attempts:1}]',
    options: [
      'Returns 2 without rejecting',
      'Throws "Max retries" and rejects immediately',
      'Returns 3',
      'Returns 0',
    ],
    correctOptionIndex: 0,
    explanation: 'Promise.allSettled waits for all jobs and catches individual rejections, so the 2 valid jobs increment succeeded to 2.',
  };
}

function waitForWsMessage(
  messages: WsServerMessage[],
  predicate: (m: WsServerMessage) => boolean,
  timeoutMs = 2000,
): Promise<WsServerMessage> {
  const existing = messages.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const found = messages.find(predicate);
      if (found) {
        clearInterval(timer);
        resolve(found);
      } else if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS message. Received: ${JSON.stringify(messages.map((m) => m.type))}`));
      }
    }, 10);
  });
}

describe('Phase 3 Gate (Daemon): HTTP + WebSocket + SQLite + State Machine e2e', () => {
  let tmpDir: string;
  let dbPath: string;
  let daemon: DaemonServer;
  let baseUrl: string;
  let wsUrl: string;
  const workspacePath = 'c:/Users/prazw/explorations/codedrill';

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-e2e-'));
    dbPath = path.join(tmpDir, 'state.db');

    daemon = createDaemonServer({
      port: 0,
      dbPath,
      warmupMs: 80,
      debounceMs: 40,
      pipeline: async ({ workspacePath: wp, filePath }) => [
        makeSampleDrill(wp, filePath, `drill-${path.basename(filePath)}`),
      ],
    });

    const started = await daemon.start();
    baseUrl = started.url;
    wsUrl = started.wsUrl;
  });

  afterEach(async () => {
    await daemon.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs full lifecycle: FILE_MUTATED -> TURN_START -> SHOW_DRILL (<200ms) -> result & SM-2 -> AGENT_STOP (fullyIdle false vs true)', async () => {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string };
    expect(health.status).toBe('ok');

    // 2. Connect WebSocket client
    const received: WsServerMessage[] = [];
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(err));
    });
    ws.addEventListener('message', (ev) => {
      const parsed = WsServerMessageSchema.parse(JSON.parse(String(ev.data)));
      received.push(parsed);
    });

    try {
      const sessionId = 'e2e-session-1';
      const now = Date.now();

      // 3. FILE_MUTATED triggers debounced pre-warm pipeline -> SQLite drill cache
      const mutRes = await fetch(`${baseUrl}/api/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: 'ev-mut-1',
          timestampMs: now,
          source: 'antigravity',
          sessionId,
          workspacePath,
          type: 'FILE_MUTATED',
          metadata: {
            toolName: 'edit_file',
            filePath: 'src/payments/retryQueue.ts',
          },
        }),
      });
      expect(mutRes.status).toBe(202);

      // Wait for debounce (40ms) + pipeline completion
      await new Promise((r) => setTimeout(r, 150));

      const pendingRes = await fetch(
        `${baseUrl}/api/drills/pending?workspace=${encodeURIComponent(workspacePath)}`,
      );
      expect(pendingRes.status).toBe(200);
      const pendingBody = (await pendingRes.json()) as { drill: MicroDrill | null; queueDepth: number };
      expect(pendingBody.drill).not.toBeNull();
      expect(pendingBody.drill?.id).toBe('drill-retryQueue.ts');

      // 4. TURN_START (PreInvocation) -> warmup (80ms) -> SHOW_DRILL arrives in <200ms once ready
      const turnSentAt = performance.now();
      const turnRes = await fetch(`${baseUrl}/api/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: 'ev-turn-1',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId,
          workspacePath,
          type: 'TURN_START',
          metadata: {
            lastUserInput: 'Refactor payment retry queue',
          },
        }),
      });
      expect(turnRes.status).toBe(202);

      const showMsg = await waitForWsMessage(received, (m) => m.type === 'SHOW_DRILL', 1000);
      const latencyAfterWarmup = performance.now() - turnSentAt - 80;
      expect(showMsg.type).toBe('SHOW_DRILL');
      expect(latencyAfterWarmup).toBeLessThan(200);

      if (showMsg.type !== 'SHOW_DRILL') throw new Error('Expected SHOW_DRILL');
      const drillId = showMsg.drill.id;

      // 5. Submit incorrect answer first -> verify SM-2 schedules 1-day (24h) review & DB updates
      const missRes = await fetch(`${baseUrl}/api/drills/${encodeURIComponent(drillId)}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          drillId,
          sessionId,
          workspacePath,
          correct: false,
          durationMs: 4200,
          selectedAnswer: 1,
          skipped: false,
        }),
      });
      expect(missRes.status).toBe(200);
      const missData = (await missRes.json()) as {
        recorded: boolean;
        sm2: { intervalDays: number; repetitions: number };
        streak: number;
        debtSummary: unknown;
      };
      expect(missData.recorded).toBe(true);
      expect(missData.sm2.intervalDays).toBe(1);
      expect(missData.sm2.repetitions).toBe(0);
      expect(missData.streak).toBe(0);

      // Submit correct answer -> verify SM-2 advances & mastery/debt summary updates
      const passRes = await fetch(`${baseUrl}/api/drills/${encodeURIComponent(drillId)}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          drillId,
          sessionId,
          workspacePath,
          correct: true,
          durationMs: 3100,
          selectedAnswer: 0,
          skipped: false,
        }),
      });
      expect(passRes.status).toBe(200);
      const passData = (await passRes.json()) as {
        recorded: boolean;
        streak: number;
        debtSummary: unknown;
      };
      expect(passData.recorded).toBe(true);
      expect(passData.streak).toBe(1);

      const recordedMsg = await waitForWsMessage(received, (m) => m.type === 'DRILL_RECORDED', 1000);
      expect(recordedMsg.type).toBe('DRILL_RECORDED');

      const debtRes = await fetch(
        `${baseUrl}/api/debt?workspace=${encodeURIComponent(workspacePath)}`,
      );
      expect(debtRes.status).toBe(200);
      const debt = ComprehensionDebtSummarySchema.parse(await debtRes.json());
      expect(debt.totalDrillsCompleted).toBe(2);
      expect(debt.correctCount).toBe(1);
      expect(debt.accuracyRate).toBeCloseTo(0.5, 2);

      // 6. AGENT_STOP with fullyIdle: false -> MUST stay waiting (NO AGENT_COMPLETED)
      const stopNotIdleRes = await fetch(`${baseUrl}/api/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: 'ev-stop-false',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId,
          workspacePath,
          type: 'AGENT_STOP',
          metadata: {
            fullyIdle: false,
            terminationReason: 'subagent_running',
          },
        }),
      });
      expect(stopNotIdleRes.status).toBe(202);
      await new Promise((r) => setTimeout(r, 100));
      expect(received.some((m) => m.type === 'AGENT_COMPLETED')).toBe(false);

      // 7. AGENT_STOP with fullyIdle: true -> MUST emit AGENT_COMPLETED and transition to IDLE
      const stopIdleRes = await fetch(`${baseUrl}/api/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: 'ev-stop-true',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId,
          workspacePath,
          type: 'AGENT_STOP',
          metadata: {
            fullyIdle: true,
            terminationReason: 'completed',
          },
        }),
      });
      expect(stopIdleRes.status).toBe(202);

      const completedMsg = await waitForWsMessage(
        received,
        (m) => m.type === 'AGENT_COMPLETED',
        1000,
      );
      expect(completedMsg.type).toBe('AGENT_COMPLETED');

      const stateRes = await fetch(
        `${baseUrl}/api/state?workspace=${encodeURIComponent(workspacePath)}`,
      );
      const stateBody = (await stateRes.json()) as {
        sessions: Array<{ sessionId: string; state: string }>;
      };
      const sess = stateBody.sessions.find((s) => s.sessionId === sessionId);
      expect(sess?.state).toBe('IDLE');
    } finally {
      ws.close();
    }
  });

  it('seeds 4 diverse non-MCQ drills, never repeats an answered drill, returns null when all caught up, and serves DiffSummaryDiagram', async () => {
    const seedRes = await fetch(`${baseUrl}/api/demo/seed?force=1`, {
      method: 'POST',
    });
    expect(seedRes.status).toBe(201);
    const seedBody = (await seedRes.json()) as {
      seeded: boolean;
      count: number;
      drills: MicroDrill[];
    };
    expect(seedBody.seeded).toBe(true);
    expect(seedBody.count).toBe(4);

    const seenIds = new Set<string>();
    const seenTypes = new Set<string>();

    // Answer all 4 pending drills one by one and verify zero repeats
    for (let i = 0; i < 4; i++) {
      const pendingRes = await fetch(`${baseUrl}/api/drills/pending`);
      expect(pendingRes.status).toBe(200);
      const pending = (await pendingRes.json()) as { drill: MicroDrill | null; queueDepth: number };
      expect(pending.drill, `Expected pending drill #${i + 1}`).not.toBeNull();
      const drill = pending.drill!;
      expect(seenIds.has(drill.id), `Drill ${drill.id} repeated immediately!`).toBe(false);
      seenIds.add(drill.id);
      seenTypes.add(drill.type);

      const submitRes = await fetch(`${baseUrl}/api/drills/${encodeURIComponent(drill.id)}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          drillId: drill.id,
          workspacePath: drill.workspacePath,
          correct: i % 2 === 0, // mix correct and missed to verify SM-2 doesn't immediately repeat missed drills either
          durationMs: 2500,
          selectedAnswer: 'test',
          skipped: false,
        }),
      });
      expect(submitRes.status).toBe(200);
    }

    expect(seenIds.size).toBe(4);
    expect(seenTypes).toEqual(
      new Set(['execution_order', 'invariant_hunter', 'edge_case_toggle', 'diff_intent_match']),
    );

    // Once all 4 are answered, GET /api/drills/pending MUST return null (All Caught Up!)
    const emptyRes = await fetch(`${baseUrl}/api/drills/pending`);
    expect(emptyRes.status).toBe(200);
    const emptyBody = (await emptyRes.json()) as { drill: MicroDrill | null; queueDepth: number };
    expect(emptyBody.drill).toBeNull();
    expect(emptyBody.queueDepth).toBe(0);

    // GET /api/summary/diffs returns a valid DiffSummaryDiagram with added, updated, and deleted nodes
    const diffRes = await fetch(
      `${baseUrl}/api/summary/diffs?workspace=${encodeURIComponent(tmpDir)}`,
    );
    expect(diffRes.status).toBe(200);
    const diagram = DiffSummaryDiagramSchema.parse(await diffRes.json());
    const kinds = new Set(diagram.nodes.map((n) => n.changeKind));
    expect(kinds.has('added')).toBe(true);
    expect(kinds.has('updated')).toBe(true);
    expect(kinds.has('deleted')).toBe(true);
    expect(diagram.edges.length).toBeGreaterThan(0);
  });
});
