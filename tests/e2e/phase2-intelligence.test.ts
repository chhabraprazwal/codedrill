import { describe, it, expect } from 'vitest';
import { harvestDiff } from '@codedrill/diff-harvester';
import { generateDrill, verifyDrill } from '@codedrill/drill-engine';
import { MicroDrillSchema, type MicroDrill } from '@codedrill/shared';
import {
  REAL_CODE_DIFF_FIXTURES,
  SKIP_AND_REDACTION_FIXTURES,
} from '../fixtures/diffs.js';

const WORKSPACE = 'c:/Users/prazw/explorations/codedrill';

function assertZeroHallucinatedLines(drill: MicroDrill): void {
  const minLine = drill.codeSnippet.startLine;
  const maxLine = drill.codeSnippet.startLine + drill.codeSnippet.lines.length - 1;
  expect(drill.codeSnippet.lines.length).toBeGreaterThan(0);

  if (drill.codeSnippet.highlightedLines) {
    for (const line of drill.codeSnippet.highlightedLines) {
      expect(line, `highlightedLine ${line} out of [${minLine}, ${maxLine}] in ${drill.id}`).toBeGreaterThanOrEqual(minLine);
      expect(line, `highlightedLine ${line} out of [${minLine}, ${maxLine}] in ${drill.id}`).toBeLessThanOrEqual(maxLine);
    }
  }

  if (drill.type === 'invariant_hunter') {
    for (const line of drill.selectableLines) {
      expect(line, `selectableLine ${line} out of [${minLine}, ${maxLine}] in ${drill.id}`).toBeGreaterThanOrEqual(minLine);
      expect(line, `selectableLine ${line} out of [${minLine}, ${maxLine}] in ${drill.id}`).toBeLessThanOrEqual(maxLine);
    }
    if (typeof drill.correctLine === 'number') {
      expect(drill.correctLine).toBeGreaterThanOrEqual(minLine);
      expect(drill.correctLine).toBeLessThanOrEqual(maxLine);
    }
  }
}

describe('Phase 2 Gate: diff-harvester -> drill-engine e2e', () => {
  it('produces >=8/10 schema-verified drills in <4s each with ZERO hallucinated line numbers across 10 multi-language diffs', async () => {
    expect(REAL_CODE_DIFF_FIXTURES.length).toBe(10);

    let verifiedCount = 0;
    const generatedTypes = new Set<string>();

    for (let i = 0; i < REAL_CODE_DIFF_FIXTURES.length; i++) {
      const fixture = REAL_CODE_DIFF_FIXTURES[i];
      const start = performance.now();

      const hunk = await harvestDiff({
        workspacePath: WORKSPACE,
        filePath: fixture.filePath,
        rawDiff: fixture.rawDiff,
        commitOrTurnRef: `fixture-${fixture.id}`,
      });

      expect(hunk.skipped, `Expected real diff ${fixture.id} not to be skipped`).toBe(false);

      const drill = await generateDrill(hunk, {
        disableRemoteLlm: true,
        invariantSequenceIndex: i,
      });

      const elapsedMs = performance.now() - start;
      expect(elapsedMs, `${fixture.id} took ${elapsedMs.toFixed(1)}ms (>4000ms)`).toBeLessThan(4000);

      if (drill) {
        const schemaRes = MicroDrillSchema.safeParse(drill);
        expect(schemaRes.success, `Schema failed for ${fixture.id}`).toBe(true);

        const gateRes = verifyDrill(drill, { hunk, checkDiskFile: false });
        expect(gateRes.valid, `verifyDrill failed for ${fixture.id}: ${gateRes.errors.join('; ')}`).toBe(true);

        assertZeroHallucinatedLines(drill);
        verifiedCount += 1;
        generatedTypes.add(drill.type);
      }
    }

    expect(verifiedCount).toBeGreaterThanOrEqual(8);
    expect(generatedTypes.size).toBeGreaterThanOrEqual(3);
  });

  it('skips lockfiles, formatting-only diffs, and .env files completely', async () => {
    const skipFixtures = SKIP_AND_REDACTION_FIXTURES.filter((f) => f.expectSkip);
    expect(skipFixtures.length).toBeGreaterThanOrEqual(3);

    for (const fixture of skipFixtures) {
      const hunk = await harvestDiff({
        workspacePath: WORKSPACE,
        filePath: fixture.filePath,
        rawDiff: fixture.rawDiff,
      });
      expect(hunk.skipped, `Expected ${fixture.id} to be skipped`).toBe(true);

      const drill = await generateDrill(hunk, { disableRemoteLlm: true });
      expect(drill, `Expected null drill for skipped ${fixture.id}`).toBeNull();

      if (fixture.forbiddenSecrets) {
        const serialized = JSON.stringify(hunk);
        for (const secret of fixture.forbiddenSecrets) {
          expect(serialized).not.toContain(secret);
        }
      }
    }
  });

  it('redacts embedded API keys, JWTs, private keys, and DB passwords before reaching drill generation', async () => {
    const secretFixture = SKIP_AND_REDACTION_FIXTURES.find((f) => f.id === 'ts-embedded-secrets');
    expect(secretFixture).toBeDefined();

    const hunk = await harvestDiff({
      workspacePath: WORKSPACE,
      filePath: secretFixture!.filePath,
      rawDiff: secretFixture!.rawDiff,
    });
    expect(hunk.skipped).toBe(false);

    const hunkJson = JSON.stringify(hunk);
    expect(hunkJson).toContain('[REDACTED_SECRET]');
    for (const secret of secretFixture!.forbiddenSecrets!) {
      expect(hunkJson, `Secret leaked in harvested hunk: ${secret}`).not.toContain(secret);
    }

    const drill = await generateDrill(hunk, { disableRemoteLlm: true });
    expect(drill).not.toBeNull();
    const drillJson = JSON.stringify(drill);
    for (const secret of secretFixture!.forbiddenSecrets!) {
      expect(drillJson, `Secret leaked in generated drill: ${secret}`).not.toContain(secret);
    }
  });

  it('enforces >=25% NO_DEFECT drills for invariant_hunter', async () => {
    let totalInvariant = 0;
    let noDefectCount = 0;

    for (let i = 0; i < REAL_CODE_DIFF_FIXTURES.length; i++) {
      const fixture = REAL_CODE_DIFF_FIXTURES[i];
      const hunk = await harvestDiff({
        workspacePath: WORKSPACE,
        filePath: fixture.filePath,
        rawDiff: fixture.rawDiff,
      });
      const drill = await generateDrill(hunk, {
        preferredType: 'invariant_hunter',
        disableRemoteLlm: true,
        invariantSequenceIndex: i,
      });

      expect(drill).not.toBeNull();
      expect(drill!.type).toBe('invariant_hunter');
      if (drill!.type === 'invariant_hunter') {
        totalInvariant += 1;
        expect(drill!.allowNoDefectOption).toBe(true);
        if (drill!.correctLine === 'NO_DEFECT') {
          noDefectCount += 1;
        }
        assertZeroHallucinatedLines(drill!);
      }
    }

    expect(totalInvariant).toBe(10);
    const ratio = noDefectCount / totalInvariant;
    expect(ratio, `NO_DEFECT ratio was ${(ratio * 100).toFixed(1)}% (<25%)`).toBeGreaterThanOrEqual(0.25);
  });

  it('generates valid execution_order drills and rejects invalid permutations in verifyDrill', async () => {
    const fixture = REAL_CODE_DIFF_FIXTURES[0];
    const hunk = await harvestDiff({
      workspacePath: WORKSPACE,
      filePath: fixture.filePath,
      rawDiff: fixture.rawDiff,
      commitOrTurnRef: 'exec-order-test',
    });

    const drill = await generateDrill(hunk, {
      preferredType: 'execution_order',
      disableRemoteLlm: true,
    });

    expect(drill).not.toBeNull();
    expect(drill!.type).toBe('execution_order');
    if (drill!.type !== 'execution_order') throw new Error('Expected execution_order');

    expect(MicroDrillSchema.safeParse(drill).success).toBe(true);
    expect(drill.steps.length).toBeGreaterThanOrEqual(3);
    expect(drill.steps.length).toBeLessThanOrEqual(6);
    expect(verifyDrill(drill, { hunk, checkDiskFile: false }).valid).toBe(true);

    // Invalid permutation: duplicate step ID in correctOrder must fail verifyDrill
    const invalidDup = {
      ...drill,
      correctOrder: drill.steps.map(() => drill.steps[0].id),
    };
    expect(verifyDrill(invalidDup, { hunk, checkDiskFile: false }).valid).toBe(false);

    // Invalid permutation: unknown step ID must fail verifyDrill
    const invalidUnknown = {
      ...drill,
      correctOrder: [...drill.correctOrder.slice(0, -1), 'nonexistent-step-id'],
    };
    expect(verifyDrill(invalidUnknown, { hunk, checkDiskFile: false }).valid).toBe(false);
  });
});
