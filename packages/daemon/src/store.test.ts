import { afterEach, describe, expect, it } from 'vitest';
import { ComprehensionDebtSummarySchema, MicroDrill } from '@codedrill/shared';
import { DaemonStore } from './store.js';

function makeDrill(overrides: Partial<MicroDrill> & { id: string }): MicroDrill {
  return {
    type: 'execution_tracer',
    workspacePath: 'C:\\Users\\dev\\repo',
    filePath: 'src/auth/token.ts',
    symbolName: 'verifyToken',
    commitOrTurnRef: 'turn-1',
    riskScore: 80,
    estimatedSeconds: 30,
    conceptTag: 'auth-boundary',
    title: 'Trace token verification',
    codeSnippet: {
      language: 'typescript',
      startLine: 10,
      lines: ['export async function verifyToken(raw: string) {', '  if (!raw) throw new Error("missing");', '  return raw.trim();', '}'],
      highlightedLines: [11],
    },
    explanation: 'Empty tokens throw immediately before trimming.',
    prompt: 'What happens when raw is empty?',
    inputDescription: 'raw = ""',
    options: ['Returns ""', 'Throws Error("missing")', 'Returns undefined'],
    correctOptionIndex: 1,
    ...overrides,
  } as MicroDrill;
}

describe('DaemonStore (SQLite)', () => {
  const stores: DaemonStore[] = [];

  function createStore(): DaemonStore {
    const s = new DaemonStore(':memory:');
    stores.push(s);
    return s;
  }

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  it('saves drills and selects highest-risk unplayed drill for workspace', () => {
    const store = createStore();
    store.saveDrill(makeDrill({ id: 'd-low', riskScore: 30 }), 1000);
    store.saveDrill(makeDrill({ id: 'd-high', riskScore: 90 }), 2000);
    store.saveDrill(makeDrill({ id: 'd-other', workspacePath: 'C:\\other', riskScore: 99 }), 3000);

    // Matches with different slash/casing on Windows
    const next = store.getNextPendingDrill('c:/users/dev/repo', 4000);
    expect(next?.id).toBe('d-high');
    expect(store.getPendingDrillCount('c:/users/dev/repo', 4000)).toBe(2);
  });

  it('records attempts, updates SM-2 schedule, and resurfaces due reviews', () => {
    const store = createStore();
    const t0 = 1_700_000_000_000;
    store.saveDrill(makeDrill({ id: 'd-1', riskScore: 75 }), t0);

    // Miss the drill -> due in 24h
    const res1 = store.recordAttempt({
      drillId: 'd-1',
      correct: false,
      elapsedMs: 4200,
      answeredAtMs: t0,
    });
    expect(res1).not.toBeNull();
    expect(res1!.sm2.intervalDays).toBe(1);
    expect(res1!.streak).toBe(0);

    // Not due yet 1 hour later
    expect(store.getNextPendingDrill('C:\\Users\\dev\\repo', t0 + 3600_000)).toBeNull();

    // Due 24 hours later
    const dueDrill = store.getNextPendingDrill('C:\\Users\\dev\\repo', t0 + 24 * 3600_000);
    expect(dueDrill?.id).toBe('d-1');

    // Answer correctly -> due in 3 days, streak becomes 1
    const res2 = store.recordAttempt({
      drillId: 'd-1',
      correct: true,
      elapsedMs: 3100,
      answeredAtMs: t0 + 24 * 3600_000,
    });
    expect(res2!.sm2.intervalDays).toBe(3);
    expect(res2!.streak).toBe(1);
  });

  it('computes schema-valid ComprehensionDebtSummary', () => {
    const store = createStore();
    const now = 1_700_000_000_000;
    store.saveDrill(makeDrill({ id: 'd-1', filePath: 'src/auth/token.ts', riskScore: 85 }), now);
    store.saveDrill(makeDrill({ id: 'd-2', filePath: 'src/db/query.ts', riskScore: 70 }), now);

    store.recordAttempt({ drillId: 'd-1', correct: true, elapsedMs: 2500, answeredAtMs: now + 100 });

    const debt = store.getComprehensionDebt('C:\\Users\\dev\\repo', now + 200);
    const parsed = ComprehensionDebtSummarySchema.parse(debt);
    expect(parsed.totalDrillsCompleted).toBe(1);
    expect(parsed.correctCount).toBe(1);
    expect(parsed.accuracyRate).toBe(1);
    expect(parsed.currentStreak).toBe(1);
    expect(parsed.pendingDrillCount).toBe(1);
    expect(parsed.highRiskUnreviewedCount).toBe(1);
    expect(parsed.items).toHaveLength(2);
  });

  it('tracks wait_metrics lifecycle', () => {
    const store = createStore();
    const id = store.startWaitMetric('sess-1', 1000);
    store.markWaitMetricDrillServed(id);
    store.finishWaitMetric(id, 15_000);

    const metrics = store.getWaitMetrics('sess-1');
    expect(metrics).toHaveLength(1);
    expect(metrics[0].duration_ms).toBe(14_000);
    expect(metrics[0].drill_served).toBe(1);
  });
});
