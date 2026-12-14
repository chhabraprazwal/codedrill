import { describe, expect, it } from 'vitest';
import {
  AgentSourceSchema,
  ComprehensionDebtSummarySchema,
  DiffSummaryDiagramSchema,
  DrillResultSubmissionSchema,
  MicroDrillSchema,
  NormalizedAgentEventSchema,
  SessionWaitStateSchema,
  WsServerMessageSchema,
  type MicroDrill,
} from './index.js';

describe('@codedrill/shared schemas', () => {
  it('validates NormalizedAgentEvent with metadata', () => {
    const parsed = NormalizedAgentEventSchema.parse({
      eventId: 'evt-1',
      timestampMs: 1700000000000,
      source: 'antigravity',
      sessionId: 'sess-123',
      rootSessionId: 'root-1',
      workspacePath: 'c:/Users/prazw/explorations/codedrill',
      artifactDir: 'c:/Users/prazw/.gemini/antigravity/brain/sess-123',
      type: 'FILE_MUTATED',
      metadata: {
        toolCallId: 'tc-1',
        toolName: 'edit_file',
        filePath: 'packages/shared/src/index.ts',
        stepIdx: 2,
      },
    });

    expect(parsed.source).toBe('antigravity');
    expect(parsed.type).toBe('FILE_MUTATED');
    expect(parsed.metadata.filePath).toBe('packages/shared/src/index.ts');
  });

  it('rejects invalid agent sources', () => {
    expect(AgentSourceSchema.safeParse('unknown-agent').success).toBe(false);
  });

  it('validates all 5 MicroDrill discriminated union variants', () => {
    const base = {
      id: 'drill-1',
      workspacePath: '/repo',
      filePath: 'src/auth.ts',
      symbolName: 'verifyToken',
      commitOrTurnRef: 'turn-42',
      riskScore: 82,
      estimatedSeconds: 60 as const,
      conceptTag: 'auth-expiry',
      title: 'Check token expiry boundary',
      codeSnippet: {
        language: 'typescript',
        startLine: 10,
        lines: ['export function isExpired(exp: number, now: number) {', '  return exp <= now;', '}'],
        highlightedLines: [11],
      },
      explanation: 'Tokens expire when exp <= now.',
    };

    const drills: MicroDrill[] = [
      {
        ...base,
        type: 'execution_tracer',
        prompt: 'What does isExpired(100, 100) return?',
        inputDescription: 'exp = 100, now = 100',
        options: ['true', 'false', 'throws'],
        correctOptionIndex: 0,
      },
      {
        ...base,
        id: 'drill-2',
        type: 'invariant_hunter',
        prompt: 'Select the line that violates the boundary invariant, or NO_DEFECT.',
        selectableLines: [10, 11, 12],
        allowNoDefectOption: true,
        correctLine: 'NO_DEFECT',
      },
      {
        ...base,
        id: 'drill-3',
        type: 'blast_radius_picker',
        prompt: 'Which callers break if isExpired becomes async?',
        changedSymbol: 'isExpired',
        candidateCallers: [
          { id: 'c1', label: 'authMiddleware', filePath: 'src/middleware.ts' },
          { id: 'c2', label: 'formatDate', filePath: 'src/date.ts' },
        ],
        correctCallerIds: ['c1'],
      },
      {
        ...base,
        id: 'drill-4',
        type: 'diff_intent_match',
        prompt: 'What is the primary intent of this diff?',
        diffHunk: '- return exp < now;\n+ return exp <= now;',
        options: [
          'Reject tokens at exact expiration timestamp',
          'Allow 1 second clock skew',
        ],
        correctOptionIndex: 0,
      },
      {
        ...base,
        id: 'drill-5',
        type: 'edge_case_toggle',
        prompt: 'Which edge cases fail?',
        cases: [
          { id: 'e1', label: 'exp = 0', inputSummary: 'exp=0, now=1', expectedOutcome: 'pass' },
          { id: 'e2', label: 'exp = NaN', inputSummary: 'exp=NaN, now=1', expectedOutcome: 'fail' },
        ],
        correctFailingCaseIds: ['e2'],
      },
      {
        ...base,
        id: 'drill-6',
        type: 'execution_order',
        prompt: 'Order the runtime steps of verifyToken.',
        steps: [
          { id: 's1', label: 'Decode JWT header', codeRef: 'L10' },
          { id: 's2', label: 'Verify HMAC signature', codeRef: 'L11' },
          { id: 's3', label: 'Check exp <= now', codeRef: 'L12' },
        ],
        correctOrder: ['s1', 's2', 's3'],
      },
    ];

    for (const drill of drills) {
      const result = MicroDrillSchema.safeParse(drill);
      expect(result.success).toBe(true);
    }
  });

  it('validates invariant_hunter with numeric line and rejects invalid estimatedSeconds', () => {
    const valid = MicroDrillSchema.safeParse({
      id: 'drill-inv-num',
      workspacePath: '/repo',
      filePath: 'src/a.ts',
      commitOrTurnRef: 'HEAD',
      riskScore: 50,
      estimatedSeconds: 30,
      conceptTag: 'null-safety',
      title: 'Null deref',
      codeSnippet: { language: 'ts', startLine: 1, lines: ['a.b'] },
      explanation: 'a may be null',
      type: 'invariant_hunter',
      prompt: 'Find the bug',
      selectableLines: [1],
      allowNoDefectOption: false,
      correctLine: 1,
    });
    expect(valid.success).toBe(true);

    const invalid = MicroDrillSchema.safeParse({
      ...(valid.success ? valid.data : {}),
      estimatedSeconds: 45,
    });
    expect(invalid.success).toBe(false);
  });

  it('validates WebSocket and REST schemas', () => {
    const session = SessionWaitStateSchema.parse({
      sessionId: 's1',
      workspacePath: '/repo',
      source: 'antigravity',
      state: 'AGENT_WORKING',
      lastEventAtMs: 1000,
    });
    expect(session.completedDuringDrill).toBe(false);
    expect(session.mutatedFiles).toEqual([]);

    const debt = ComprehensionDebtSummarySchema.parse({
      workspacePath: '/repo',
      totalDrillsCompleted: 4,
      correctCount: 3,
      accuracyRate: 0.75,
      currentStreak: 2,
      pendingDrillCount: 1,
      highRiskUnreviewedCount: 2,
      overallDebtScore: 34,
      items: [
        {
          filePath: 'src/auth.ts',
          conceptTag: 'auth',
          riskScore: 80,
          unreviewedCommitsOrTurns: 2,
          masteryScore: 0.5,
          lastMutatedAtMs: 1000,
        },
      ],
    });

    const submission = DrillResultSubmissionSchema.parse({
      drillId: 'd1',
      workspacePath: '/repo',
      correct: true,
      durationMs: 12000,
      selectedAnswer: 0,
    });
    expect(submission.skipped).toBe(false);

    const wsMsg = WsServerMessageSchema.parse({
      type: 'DRILL_RECORDED',
      drillId: 'd1',
      correct: true,
      streak: 2,
      debtSummary: debt,
    });
    expect(wsMsg.type).toBe('DRILL_RECORDED');

    const diagram = DiffSummaryDiagramSchema.parse({
      workspacePath: '/repo',
      generatedAtMs: 1700000000000,
      totals: { added: 1, updated: 1, deleted: 1, filesChanged: 3 },
      nodes: [
        {
          id: 'n1',
          label: 'retryQueue.ts',
          filePath: 'src/retryQueue.ts',
          changeKind: 'added',
          linesAdded: 45,
          linesDeleted: 0,
          summary: 'Added exponential backoff retry queue',
          riskScore: 72,
          drilled: true,
          layer: 'core',
        },
        {
          id: 'n2',
          label: 'webhook.ts',
          filePath: 'src/webhook.ts',
          changeKind: 'updated',
          linesAdded: 18,
          linesDeleted: 9,
          summary: 'Wired webhook handler to retryQueue',
          riskScore: 81,
          drilled: true,
          layer: 'api',
        },
        {
          id: 'n3',
          label: 'legacyPoller.ts',
          filePath: 'src/legacyPoller.ts',
          changeKind: 'deleted',
          linesAdded: 0,
          linesDeleted: 64,
          summary: 'Removed deprecated polling loop',
          layer: 'data',
        },
      ],
      edges: [
        { from: 'n2', to: 'n1', label: 'enqueues retries', impacted: true },
      ],
    });
    expect(diagram.nodes).toHaveLength(3);
    expect(diagram.totals.filesChanged).toBe(3);
  });
});
