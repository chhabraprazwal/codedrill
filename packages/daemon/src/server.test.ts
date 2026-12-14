import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  ComprehensionDebtSummarySchema,
  DiffSummaryDiagramSchema,
  MicroDrill,
  WsServerMessage,
  WsServerMessageSchema,
} from '@codedrill/shared';
import { createDaemonServer, DaemonServer, getDefaultUiDistDir } from './server.js';

function makeDrill(workspacePath: string, filePath: string): MicroDrill {
  return {
    type: 'invariant_hunter',
    id: `drill-${filePath.replace(/[^a-z0-9]/gi, '_')}`,
    workspacePath,
    filePath,
    symbolName: 'processPayment',
    commitOrTurnRef: 'turn-42',
    riskScore: 88,
    estimatedSeconds: 60,
    conceptTag: 'transactions',
    title: 'Check payment invariant',
    codeSnippet: {
      language: 'typescript',
      startLine: 20,
      lines: [
        'export async function processPayment(amount: number) {',
        '  if (amount <= 0) throw new Error("invalid");',
        '  return await charge(amount);',
        '}',
      ],
      highlightedLines: [21, 22],
    },
    explanation: 'Non-positive amounts are rejected before charging.',
    prompt: 'Select the line that violates the invariant, or NO_DEFECT.',
    selectableLines: [21, 22],
    allowNoDefectOption: true,
    correctLine: 'NO_DEFECT',
  };
}

function waitForWsMessage(
  ws: WebSocket,
  predicate: (msg: WsServerMessage) => boolean,
  timeoutMs = 3000,
): Promise<WsServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
    }, timeoutMs);

    const onMessage = (data: WebSocket.RawData) => {
      const parsed = WsServerMessageSchema.parse(JSON.parse(data.toString()));
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(parsed);
      }
    };

    ws.on('message', onMessage);
  });
}

describe('Daemon HTTP + WebSocket Server', () => {
  const servers: DaemonServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.stop();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles full lifecycle: FILE_MUTATED -> pre-warm -> TURN_START -> SHOW_DRILL -> result -> debt -> AGENT_STOP', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-daemon-test-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'state.db');
    const workspacePath = 'C:\\Users\\dev\\my-app';

    const daemon = createDaemonServer({
      port: 0,
      dbPath,
      warmupMs: 80,
      debounceMs: 30,
      pipeline: async (job) => makeDrill(job.workspacePath, job.filePath),
    });
    servers.push(daemon);

    const { host, url, wsUrl } = await daemon.start();
    expect(host).toBe('127.0.0.1');

    // Health check
    const healthRes = await fetch(`${url}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; dbPath: string };
    expect(health.status).toBe('ok');
    expect(health.dbPath).toBe(dbPath);

    // Connect WebSocket
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    try {
      // 1. Send FILE_MUTATED -> triggers debounced pre-warm pipeline
      const mutateRes = await fetch(`${url}/api/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'evt-1',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId: 'sess-1',
          workspacePath,
          type: 'FILE_MUTATED',
          metadata: { filePath: 'src/payments.ts' },
        }),
      });
      expect(mutateRes.status).toBe(202);

      // 2. Listen for SHOW_DRILL and send TURN_START
      const showDrillPromise = waitForWsMessage(ws, (m) => m.type === 'SHOW_DRILL');
      const turnRes = await fetch(`${url}/api/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'evt-2',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId: 'sess-1',
          workspacePath,
          type: 'TURN_START',
          metadata: {},
        }),
      });
      expect(turnRes.status).toBe(202);

      const showMsg = await showDrillPromise;
      expect(showMsg.type).toBe('SHOW_DRILL');
      if (showMsg.type !== 'SHOW_DRILL') throw new Error('expected SHOW_DRILL');
      const drillId = showMsg.drill.id;
      expect(showMsg.drill.filePath).toBe('src/payments.ts');

      // 3. GET /api/drills/pending returns the drill
      const pendingRes = await fetch(
        `${url}/api/drills/pending?workspace=${encodeURIComponent(workspacePath)}`,
      );
      expect(pendingRes.status).toBe(200);
      const pendingData = (await pendingRes.json()) as { drill: MicroDrill | null; queueDepth: number };
      expect(pendingData.drill?.id).toBe(drillId);
      expect(pendingData.queueDepth).toBe(1);

      // 4. POST /api/drills/:id/result records attempt & broadcasts DRILL_RECORDED
      const recordedPromise = waitForWsMessage(ws, (m) => m.type === 'DRILL_RECORDED');
      const resultRes = await fetch(`${url}/api/drills/${encodeURIComponent(drillId)}/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          correct: true,
          durationMs: 3500,
          selectedAnswer: 'NO_DEFECT',
        }),
      });
      expect(resultRes.status).toBe(200);
      const resultBody = (await resultRes.json()) as { recorded: boolean; streak: number };
      expect(resultBody.recorded).toBe(true);
      expect(resultBody.streak).toBe(1);

      const recordedMsg = await recordedPromise;
      expect(recordedMsg.type).toBe('DRILL_RECORDED');

      // 5. GET /api/debt returns schema-valid ComprehensionDebtSummary
      const debtRes = await fetch(`${url}/api/debt?workspace=${encodeURIComponent(workspacePath)}`);
      expect(debtRes.status).toBe(200);
      const debt = ComprehensionDebtSummarySchema.parse(await debtRes.json());
      expect(debt.totalDrillsCompleted).toBe(1);
      expect(debt.correctCount).toBe(1);
      expect(debt.pendingDrillCount).toBe(0);

      // 6. AGENT_STOP with fullyIdle: false keeps session waiting
      await fetch(`${url}/api/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'evt-3',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId: 'sess-1',
          workspacePath,
          type: 'AGENT_STOP',
          metadata: { fullyIdle: false },
        }),
      });
      const stateMid = (await (await fetch(`${url}/api/state`)).json()) as {
        activeSession: { state: string };
      };
      expect(stateMid.activeSession.state).toBe('DRILL_READY');

      // 7. AGENT_STOP with fullyIdle: true emits AGENT_COMPLETED and transitions to IDLE
      const completedPromise = waitForWsMessage(ws, (m) => m.type === 'AGENT_COMPLETED');
      await fetch(`${url}/api/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'evt-4',
          timestampMs: Date.now(),
          source: 'antigravity',
          sessionId: 'sess-1',
          workspacePath,
          type: 'AGENT_STOP',
          metadata: { fullyIdle: true, terminationReason: 'done' },
        }),
      });
      const completedMsg = await completedPromise;
      expect(completedMsg.type).toBe('AGENT_COMPLETED');

      const stateEnd = (await (await fetch(`${url}/api/state`)).json()) as {
        activeSession: { state: string };
      };
      expect(stateEnd.activeSession.state).toBe('IDLE');
    } finally {
      ws.close();
    }
  });

  it('serves static ui-canvas dist files when present and rejects invalid event payloads', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-ui-test-'));
    tempDirs.push(tmpDir);
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<html><body>CodeDrill UI</body></html>');
    fs.mkdirSync(path.join(tmpDir, 'assets'));
    fs.writeFileSync(path.join(tmpDir, 'assets', 'app.js'), 'console.log("ok");');

    const daemon = createDaemonServer({
      port: 0,
      dbPath: ':memory:',
      uiDistDir: tmpDir,
    });
    servers.push(daemon);
    const { url } = await daemon.start();

    const indexRes = await fetch(`${url}/`);
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain('CodeDrill UI');

    const jsRes = await fetch(`${url}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toContain('application/javascript');

    const badRes = await fetch(`${url}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invalid: true }),
    });
    expect(badRes.status).toBe(400);
  });

  it('resolves bundled ui/ directory before monorepo ../../ui-canvas/dist fallback', () => {
    const tmpBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-bundle-ui-'));
    tempDirs.push(tmpBundleDir);

    // Without ui/index.html -> falls back to ../../ui-canvas/dist
    const fallback = getDefaultUiDistDir(tmpBundleDir);
    expect(fallback).toBe(path.resolve(tmpBundleDir, '../../ui-canvas/dist'));

    // With sibling ui/index.html -> prefers bundled ui/
    const uiDir = path.join(tmpBundleDir, 'ui');
    fs.mkdirSync(uiDir, { recursive: true });
    fs.writeFileSync(path.join(uiDir, 'index.html'), '<html>bundled</html>');
    const resolved = getDefaultUiDistDir(tmpBundleDir);
    expect(resolved).toBe(uiDir);
  });

  it('seeds 4 diverse non-MCQ demo drills, never repeats answered drills, and supports force=1 reset', async () => {
    const defaultDaemon = createDaemonServer({ port: 0, dbPath: ':memory:' });
    servers.push(defaultDaemon);
    const { url: defaultUrl } = await defaultDaemon.start();

    const emptyPending = (await (await fetch(`${defaultUrl}/api/drills/pending`)).json()) as {
      drill: MicroDrill | null;
      queueDepth: number;
    };
    expect(emptyPending.drill).toBeNull();
    expect(emptyPending.queueDepth).toBe(0);

    // POST /api/demo/seed populates 4 diverse non-MCQ drills
    const seedRes = await fetch(`${defaultUrl}/api/demo/seed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspacePath: 'C:\\demo-ws' }),
    });
    expect(seedRes.status).toBe(201);
    const seededBody = (await seedRes.json()) as {
      seeded: boolean;
      count: number;
      drills: MicroDrill[];
    };
    expect(seededBody.seeded).toBe(true);
    expect(seededBody.count).toBe(4);
    expect(new Set(seededBody.drills.map((d) => d.type))).toEqual(
      new Set(['execution_order', 'invariant_hunter', 'edge_case_toggle', 'diff_intent_match']),
    );

    // Answer all 4 drills one by one and verify none repeat
    const seenIds = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const pending = (await (
        await fetch(`${defaultUrl}/api/drills/pending?workspace=${encodeURIComponent('C:\\demo-ws')}`)
      ).json()) as { drill: MicroDrill | null; queueDepth: number };
      expect(pending.drill).not.toBeNull();
      expect(pending.queueDepth).toBe(4 - i);
      expect(seenIds.has(pending.drill!.id)).toBe(false);
      seenIds.add(pending.drill!.id);

      const submitRes = await fetch(
        `${defaultUrl}/api/drills/${encodeURIComponent(pending.drill!.id)}/result`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ correct: i % 2 === 0, durationMs: 2500, selectedAnswer: 'ok' }),
        },
      );
      expect(submitRes.status).toBe(200);
    }

    // After answering all 4 (including missed ones!), pending MUST be null (never loops back!)
    const allDone = (await (
      await fetch(`${defaultUrl}/api/drills/pending?workspace=${encodeURIComponent('C:\\demo-ws')}`)
    ).json()) as { drill: MicroDrill | null; queueDepth: number };
    expect(allDone.drill).toBeNull();
    expect(allDone.queueDepth).toBe(0);

    // POST /api/demo/seed?force=1 resets demo drills to playable again
    const forceRes = await fetch(`${defaultUrl}/api/demo/seed?force=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspacePath: 'C:\\demo-ws' }),
    });
    expect(forceRes.status).toBe(201);
    const afterForce = (await (
      await fetch(`${defaultUrl}/api/drills/pending?workspace=${encodeURIComponent('C:\\demo-ws')}`)
    ).json()) as { drill: MicroDrill | null; queueDepth: number };
    expect(afterForce.drill).not.toBeNull();
    expect(afterForce.queueDepth).toBe(4);

    // seedDemo: true seeds automatically on startup when DB has zero drills
    const autoSeedDaemon = createDaemonServer({
      port: 0,
      dbPath: ':memory:',
      seedDemo: true,
    });
    servers.push(autoSeedDaemon);
    const { url: autoUrl } = await autoSeedDaemon.start();
    const autoPending = (await (await fetch(`${autoUrl}/api/drills/pending`)).json()) as {
      drill: MicroDrill | null;
      queueDepth: number;
    };
    expect(autoPending.drill?.type).toBe('execution_order');
    expect(autoPending.queueDepth).toBe(4);
  });

  it('serves GET /api/summary/diffs for both demo fallback and real git repos with added/updated/deleted files', async () => {
    const daemon = createDaemonServer({ port: 0, dbPath: ':memory:' });
    servers.push(daemon);
    const { url } = await daemon.start();

    // 1. Demo fallback (non-git workspace)
    const demoRes = await fetch(`${url}/api/summary/diffs?workspace=nonexistent-demo-ws`);
    expect(demoRes.status).toBe(200);
    const demoDiagram = DiffSummaryDiagramSchema.parse(await demoRes.json());
    expect(demoDiagram.nodes.length).toBe(5);
    expect(demoDiagram.totals.added).toBeGreaterThanOrEqual(1);
    expect(demoDiagram.totals.updated).toBeGreaterThanOrEqual(1);
    expect(demoDiagram.totals.deleted).toBeGreaterThanOrEqual(1);
    expect(demoDiagram.edges.length).toBeGreaterThanOrEqual(1);

    // 2. Real git repo with added, updated, and deleted files
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-diff-summary-'));
    tempDirs.push(repoDir);
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@codedrill.dev'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'CodeDrill Test'], { cwd: repoDir, stdio: 'ignore' });

    fs.mkdirSync(path.join(repoDir, 'src', 'api'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'api', 'handler.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(repoDir, 'src', 'data', 'oldStore.ts'), 'export const old = true;\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    // Update handler.ts, delete oldStore.ts, add newStore.ts
    fs.writeFileSync(path.join(repoDir, 'src', 'api', 'handler.ts'), 'export const a = 2;\nexport const b = 3;\n');
    fs.unlinkSync(path.join(repoDir, 'src', 'data', 'oldStore.ts'));
    fs.writeFileSync(path.join(repoDir, 'src', 'data', 'newStore.ts'), 'export const fresh = 1;\nexport const v = 2;\n');

    const gitRes = await fetch(`${url}/api/summary/diffs?workspace=${encodeURIComponent(repoDir)}`);
    expect(gitRes.status).toBe(200);
    const gitDiagram = DiffSummaryDiagramSchema.parse(await gitRes.json());
    expect(gitDiagram.totals.added).toBe(1);
    expect(gitDiagram.totals.updated).toBe(1);
    expect(gitDiagram.totals.deleted).toBe(1);
    expect(gitDiagram.nodes.find((n) => n.filePath.endsWith('newStore.ts'))?.changeKind).toBe('added');
    expect(gitDiagram.nodes.find((n) => n.filePath.endsWith('handler.ts'))?.changeKind).toBe('updated');
    expect(gitDiagram.nodes.find((n) => n.filePath.endsWith('oldStore.ts'))?.changeKind).toBe('deleted');
    expect(gitDiagram.edges.length).toBeGreaterThanOrEqual(1);
  });
});
