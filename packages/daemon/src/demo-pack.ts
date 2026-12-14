import { MicroDrill, MicroDrillSchema } from '@codedrill/shared';

/**
 * Creates a cohesive 4-drill pack showcasing non-MCQ interactive mechanics:
 * 1. execution_order (step sequencer)
 * 2. invariant_hunter (clickable code line gutter + NO_DEFECT option)
 * 3. edge_case_toggle (tactile binary input switches)
 * 4. diff_intent_match (unified diff to behavioral effect matching)
 */
export function createDemoDrillPack(workspacePath: string = process.cwd()): MicroDrill[] {
  const drills: MicroDrill[] = [
    MicroDrillSchema.parse({
      type: 'execution_order',
      id: 'demo-execution-order-refresh',
      workspacePath,
      filePath: 'src/auth/refreshSession.ts',
      symbolName: 'refreshSession',
      commitOrTurnRef: 'demo-seed',
      riskScore: 90,
      estimatedSeconds: 30,
      conceptTag: 'async-concurrency',
      title: 'Order the concurrent token refresh lifecycle',
      codeSnippet: {
        language: 'typescript',
        startLine: 14,
        lines: [
          'let inflight: Promise<string> | null = null;',
          'export async function refreshSession(fetchToken: () => Promise<string>) {',
          '  if (!inflight) {',
          '    inflight = fetchToken().finally(() => { inflight = null; });',
          '  }',
          '  return inflight;',
          '}',
        ],
        highlightedLines: [16, 17, 19],
      },
      explanation:
        'Caller 1 assigns inflight before awaiting, Caller 2 reuses the same promise, fetchToken resolves for both, and .finally() resets inflight to null.',
      prompt: 'Arrange the runtime events in the exact order they execute when two requests call refreshSession() concurrently:',
      steps: [
        {
          id: 'step-finally',
          label: '.finally() clears inflight back to null',
          codeRef: 'L17',
        },
        {
          id: 'step-assign',
          label: 'Request A sees inflight === null and invokes fetchToken()',
          codeRef: 'L16–17',
        },
        {
          id: 'step-resolve',
          label: 'fetchToken() settles and both callers receive the same token',
          codeRef: 'L19',
        },
        {
          id: 'step-reuse',
          label: 'Request B sees non-null inflight and awaits the shared promise',
          codeRef: 'L16, L19',
        },
      ],
      correctOrder: ['step-assign', 'step-reuse', 'step-resolve', 'step-finally'],
    }),

    MicroDrillSchema.parse({
      type: 'invariant_hunter',
      id: 'demo-invariant-hunter-ratelimit',
      workspacePath,
      filePath: 'src/api/rateLimiter.ts',
      symbolName: 'allowRequest',
      commitOrTurnRef: 'demo-seed',
      riskScore: 86,
      estimatedSeconds: 30,
      conceptTag: 'boundary-invariant',
      title: 'Pinpoint the off-by-one rate limit defect',
      codeSnippet: {
        language: 'typescript',
        startLine: 11,
        lines: [
          'export function allowRequest(bucket: { count: number; limit: number }): boolean {',
          '  if (bucket.limit <= 0) return false;',
          '  bucket.count += 1;',
          '  if (bucket.count > bucket.limit + 1) {',
          '    return false;',
          '  }',
          '  return true;',
          '}',
        ],
        highlightedLines: [13, 14, 15],
      },
      explanation:
        'Line 14 compares against limit + 1 instead of limit, letting one extra request slip past the configured quota.',
      prompt: 'Click the line that violates the invariant "at most `limit` requests are allowed", or choose Invariant Holds:',
      selectableLines: [12, 13, 14, 15, 17],
      allowNoDefectOption: true,
      correctLine: 14,
    }),

    MicroDrillSchema.parse({
      type: 'edge_case_toggle',
      id: 'demo-edge-case-toggle-ledger',
      workspacePath,
      filePath: 'src/data/paymentLedger.ts',
      symbolName: 'recordSettlement',
      commitOrTurnRef: 'demo-seed',
      riskScore: 82,
      estimatedSeconds: 60,
      conceptTag: 'transactions',
      title: 'Toggle which inputs fail idempotent settlement',
      codeSnippet: {
        language: 'typescript',
        startLine: 22,
        lines: [
          'export async function recordSettlement(key: string, amountCents: number, seen: Set<string>) {',
          '  if (!key.trim()) throw new Error("missing idempotency key");',
          '  if (seen.has(key)) return { status: "duplicate", charged: false };',
          '  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error("invalid amount");',
          '  seen.add(key);',
          '  return { status: "settled", charged: true };',
          '}',
        ],
        highlightedLines: [23, 24, 25],
      },
      explanation:
        'Blank keys and non-positive or fractional cent amounts throw; an already-seen key returns a safe duplicate no-op.',
      prompt: 'Toggle ON every edge case that throws an error instead of returning a settlement result:',
      cases: [
        {
          id: 'case-blank-key',
          label: 'Whitespace-only key',
          inputSummary: 'key = "   ", amountCents = 500',
          expectedOutcome: 'throws',
        },
        {
          id: 'case-duplicate',
          label: 'Replayed idempotency key',
          inputSummary: 'key = "ord_9" (already in seen), amountCents = 500',
          expectedOutcome: 'pass',
        },
        {
          id: 'case-float',
          label: 'Fractional cents amount',
          inputSummary: 'key = "ord_10", amountCents = 19.99',
          expectedOutcome: 'throws',
        },
        {
          id: 'case-valid',
          label: 'Fresh integer charge',
          inputSummary: 'key = "ord_11", amountCents = 2500',
          expectedOutcome: 'pass',
        },
      ],
      correctFailingCaseIds: ['case-blank-key', 'case-float'],
    }),

    MicroDrillSchema.parse({
      type: 'diff_intent_match',
      id: 'demo-diff-intent-middleware',
      workspacePath,
      filePath: 'src/api/sessionMiddleware.ts',
      symbolName: 'requireAuth',
      commitOrTurnRef: 'demo-seed',
      riskScore: 76,
      estimatedSeconds: 30,
      conceptTag: 'auth-boundary',
      title: 'Match the middleware diff to its runtime behavior',
      codeSnippet: {
        language: 'typescript',
        startLine: 8,
        lines: [
          'export async function requireAuth(req: Request, verify: (t: string) => Promise<User | null>) {',
          '  const header = req.headers.get("authorization") ?? "";',
          '  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";',
          '  if (!token) return new Response("Unauthorized", { status: 401 });',
          '  const user = await verify(token);',
          '  return user ? null : new Response("Session Expired", { status: 401 });',
          '}',
        ],
        highlightedLines: [10, 11, 13],
      },
      diffHunk: [
        '@@ -8,5 +8,6 @@ export async function requireAuth(req: Request, verify) {',
        '-  const token = req.headers.get("authorization")?.split(" ")[1];',
        '+  const header = req.headers.get("authorization") ?? "";',
        '+  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";',
        '+  if (!token) return new Response("Unauthorized", { status: 401 });',
        '   const user = await verify(token);',
      ].join('\n'),
      explanation:
        'Requiring the "Bearer " prefix and rejecting empty tokens prevents Basic/malformed headers from reaching verify().',
      prompt: 'Which behavioral change does this diff introduce?',
      options: [
        'Rejects non-Bearer or blank Authorization headers with 401 before calling verify()',
        'Allows Basic auth tokens by splitting on any whitespace character',
        'Caches verified users in memory across concurrent requests',
      ],
      correctOptionIndex: 0,
    }),
  ];

  return drills;
}

export function createDemoDrill(workspacePath: string = process.cwd()): MicroDrill {
  return createDemoDrillPack(workspacePath)[0];
}
