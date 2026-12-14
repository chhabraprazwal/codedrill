import { describe, expect, it, vi, afterEach } from 'vitest';
import { harvestDiff } from '@codedrill/diff-harvester';
import type { DrillType } from '@codedrill/shared';
import {
  computeNextSm2State,
  generateDrill,
  resetInvariantCounter,
  selectArchetype,
  synthesizeOfflineDrill,
  verifyDrill,
} from './index.js';

const SAMPLE_TS_DIFF = [
  '@@ -10,6 +10,9 @@ export async function chargeCustomer',
  ' export async function chargeCustomer(userId: string, amount: number) {',
  '   if (amount <= 0) throw new Error("Invalid amount");',
  '+  try {',
  '+    const res = await fetch("/api/charge", { method: "POST" });',
  '+    return await res.json();',
  '+  } catch (err) {',
  '+    throw new Error("Charge failed");',
  '+  }',
  ' }',
].join('\n');

describe('@codedrill/drill-engine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetInvariantCounter();
  });

  it('generates schema-verified, diff-grounded drills across all 6 archetypes', async () => {
    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/billing/charge.ts',
      rawDiff: SAMPLE_TS_DIFF,
    });

    const allTypes: DrillType[] = [
      'execution_tracer',
      'invariant_hunter',
      'blast_radius_picker',
      'diff_intent_match',
      'edge_case_toggle',
      'execution_order',
    ];

    for (const type of allTypes) {
      const drill = await generateDrill(hunk, {
        preferredType: type,
        disableRemoteLlm: true,
      });
      expect(drill).not.toBeNull();
      expect(drill!.type).toBe(type);
      expect(drill!.filePath).toBe('src/billing/charge.ts');

      const check = verifyDrill(drill, { hunk });
      expect(check.valid).toBe(true);
      expect(check.errors).toEqual([]);
    }
  });

  it('synthesizes shuffled execution_order steps and validates permutations in verifyDrill', async () => {
    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/billing/charge.ts',
      rawDiff: SAMPLE_TS_DIFF,
    });

    const drill = synthesizeOfflineDrill(hunk, { preferredType: 'execution_order' });
    expect(drill.type).toBe('execution_order');
    if (drill.type !== 'execution_order') return;

    expect(drill.steps.length).toBeGreaterThanOrEqual(3);
    expect(drill.steps.length).toBeLessThanOrEqual(6);
    expect(drill.correctOrder.length).toBe(drill.steps.length);
    // Shuffled display order must differ from correctOrder
    expect(drill.steps.map((s) => s.id)).not.toEqual(drill.correctOrder);
    expect(verifyDrill(drill, { hunk }).valid).toBe(true);

    // Reject invalid permutation (duplicate ID in correctOrder)
    const badPerm = verifyDrill(
      {
        ...drill,
        correctOrder: [drill.correctOrder[0]!, drill.correctOrder[0]!, ...drill.correctOrder.slice(2)],
      },
      { hunk },
    );
    expect(badPerm.valid).toBe(false);
    expect(badPerm.errors.some((e) => e.includes('Duplicate IDs in correctOrder'))).toBe(true);

    // Reject unknown step ID in correctOrder
    const unknownId = verifyDrill(
      {
        ...drill,
        correctOrder: ['nonexistent_step', ...drill.correctOrder.slice(1)],
      },
      { hunk },
    );
    expect(unknownId.valid).toBe(false);
    expect(unknownId.errors.some((e) => e.includes('not found in steps'))).toBe(true);
  });

  it('favors non-MCQ interactive archetypes in selectArchetype', async () => {
    const asyncHunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/billing/charge.ts',
      rawDiff: SAMPLE_TS_DIFF,
    });
    expect(selectArchetype(asyncHunk)).toBe('execution_order');
    expect(selectArchetype(asyncHunk)).not.toBe('execution_tracer');
  });

  it('returns null for skipped hunks (e.g. lockfiles)', async () => {
    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'pnpm-lock.yaml',
      rawDiff: '@@ -1,1 +1,2 @@\n+lockfileVersion: 9.0\n',
    });

    const drill = await generateDrill(hunk, { disableRemoteLlm: true });
    expect(drill).toBeNull();
  });

  it('enforces >= 25%-30% NO_DEFECT ratio for invariant_hunter (anti-false-positive rule)', async () => {
    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/billing/charge.ts',
      rawDiff: SAMPLE_TS_DIFF,
    });

    let noDefectCount = 0;
    const total = 12;
    for (let i = 0; i < total; i++) {
      const drill = synthesizeOfflineDrill(hunk, {
        preferredType: 'invariant_hunter',
      });
      expect(drill.type).toBe('invariant_hunter');
      if (drill.type === 'invariant_hunter') {
        expect(drill.allowNoDefectOption).toBe(true);
        if (drill.correctLine === 'NO_DEFECT') {
          noDefectCount += 1;
        }
      }
      expect(verifyDrill(drill, { hunk }).valid).toBe(true);
    }

    expect(noDefectCount / total).toBeGreaterThanOrEqual(0.25);
  });

  it('verification gate rejects hallucinated line numbers, duplicate options, and long explanations', async () => {
    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/billing/charge.ts',
      rawDiff: SAMPLE_TS_DIFF,
    });

    const baseDrill = synthesizeOfflineDrill(hunk, { preferredType: 'invariant_hunter' });
    expect(baseDrill.type).toBe('invariant_hunter');

    // Out-of-range line number
    const badLine = {
      ...baseDrill,
      selectableLines: [999],
      correctLine: 999,
    };
    const badLineRes = verifyDrill(badLine, { hunk });
    expect(badLineRes.valid).toBe(false);
    expect(badLineRes.errors.some((e) => e.includes('outside snippet range'))).toBe(true);

    // Overly long explanation (>60 words)
    const longExp = {
      ...baseDrill,
      explanation: Array.from({ length: 65 }, (_, i) => `word${i}`).join(' '),
    };
    const longExpRes = verifyDrill(longExp, { hunk });
    expect(longExpRes.valid).toBe(false);
    expect(longExpRes.errors.some((e) => e.includes('max 60'))).toBe(true);

    // Duplicate options
    const tracer = synthesizeOfflineDrill(hunk, { preferredType: 'execution_tracer' });
    if (tracer.type === 'execution_tracer') {
      const dupOpts = {
        ...tracer,
        options: ['Same option', 'same option', 'Different'],
      };
      const dupRes = verifyDrill(dupOpts, { hunk });
      expect(dupRes.valid).toBe(false);
      expect(dupRes.errors.some((e) => e.includes('Duplicate'))).toBe(true);
    }
  });

  it('discards invalid LLM JSON and falls back cleanly to verified offline synthesizer', async () => {
    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/billing/charge.ts',
      rawDiff: SAMPLE_TS_DIFF,
    });

    // Mock Gemini returning a drill with hallucinated line 9999
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      id: 'bad_llm',
                      type: 'invariant_hunter',
                      workspacePath: '/repo',
                      filePath: 'src/billing/charge.ts',
                      commitOrTurnRef: 'working-tree',
                      riskScore: 50,
                      estimatedSeconds: 30,
                      conceptTag: 'async',
                      title: 'Bad LLM',
                      codeSnippet: {
                        language: 'typescript',
                        startLine: 10,
                        lines: ['const a = 1;'],
                        highlightedLines: [9999],
                      },
                      explanation: 'Bad line.',
                      prompt: 'Pick line',
                      selectableLines: [9999],
                      allowNoDefectOption: true,
                      correctLine: 9999,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const drill = await generateDrill(hunk, {
      geminiApiKey: 'test-fake-key',
      preferredType: 'invariant_hunter',
    });

    expect(drill).not.toBeNull();
    expect(drill!.id).not.toBe('bad_llm');
    expect(verifyDrill(drill, { hunk }).valid).toBe(true);
  });

  it('computes SM-2 intervals: missed -> 24h, correct -> 24h -> 3d -> growing', () => {
    const t0 = 1_700_000_000_000;
    const DAY = 24 * 60 * 60 * 1000;

    // Missed drill resurfaces in 24h
    const missed = computeNextSm2State(null, false, t0);
    expect(missed.repetitions).toBe(0);
    expect(missed.intervalDays).toBe(1);
    expect(missed.nextReviewAtMs).toBe(t0 + DAY);
    expect(missed.easeFactor).toBe(2.3);

    // 1st correct -> 1 day
    const c1 = computeNextSm2State(missed, true, t0);
    expect(c1.repetitions).toBe(1);
    expect(c1.intervalDays).toBe(1);

    // 2nd correct -> 3 days
    const c2 = computeNextSm2State(c1, true, t0);
    expect(c2.repetitions).toBe(2);
    expect(c2.intervalDays).toBe(3);
    expect(c2.nextReviewAtMs).toBe(t0 + 3 * DAY);

    // 3rd correct -> growing interval (>3 days)
    const c3 = computeNextSm2State(c2, true, t0);
    expect(c3.repetitions).toBe(3);
    expect(c3.intervalDays).toBeGreaterThan(3);

    // Missing after streak resets to 24h
    const reset = computeNextSm2State(c3, false, t0);
    expect(reset.repetitions).toBe(0);
    expect(reset.intervalDays).toBe(1);
  });

  it('guarantees zero leakage of tripwire-mcp TRW_ canaries and secrets into generated drills', async () => {
    const rawDiff = [
      '@@ -1,4 +1,9 @@',
      ' export async function syncVault() {',
      '+  const canary = "TRW_CANARY_a1b2c3d4e5f67890";',
      '+  const apiKey = "sk-proj-11223344556677889900aabbccddeeff";',
      '+  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";',
      '+  const dsn = "postgresql://vault:MyUltraSecret99@db.local:5432/vault";',
      '+  const res = await fetch("https://vault.internal/sync", { headers: { Authorization: "Bearer tok_99887766554433221100" } });',
      '+  return { canary, apiKey, jwt, dsn, ok: res.ok };',
      ' }',
    ].join('\n');

    const hunk = await harvestDiff({
      workspacePath: '/repo',
      filePath: 'src/vault/sync.ts',
      rawDiff,
    });

    const drill = await generateDrill(hunk, { disableRemoteLlm: true });
    expect(drill).not.toBeNull();

    const drillJson = JSON.stringify(drill);
    expect(drillJson).not.toContain('TRW_CANARY_');
    expect(drillJson).not.toContain('sk-proj-');
    expect(drillJson).not.toContain('eyJhbGciOiJIUzI1NiI');
    expect(drillJson).not.toContain('MyUltraSecret99');
    expect(drillJson).not.toContain('tok_99887766554433221100');
    expect(drillJson).toContain('[REDACTED_SECRET]');
  });
});
