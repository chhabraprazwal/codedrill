import { existsSync } from 'node:fs';
import path from 'node:path';
import { MicroDrillSchema, type MicroDrill } from '@codedrill/shared';
import type { HarvestedHunk } from '@codedrill/diff-harvester';

export interface VerifyDrillContext {
  workspacePath?: string;
  hunk?: HarvestedHunk;
  checkDiskFile?: boolean;
}

export interface VerificationResult {
  valid: boolean;
  errors: string[];
  drill?: MicroDrill;
}

export const MAX_EXPLANATION_WORDS = 60;

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function findDuplicates(items: string[]): string[] {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const item of items) {
    const norm = item.trim().toLowerCase();
    if (seen.has(norm)) {
      dups.add(item);
    } else {
      seen.add(norm);
    }
  }
  return Array.from(dups);
}

/**
 * Deterministic Verification Gate:
 * 1. Validates against `@codedrill/shared` MicroDrillSchema (Zod).
 * 2. Verifies filePath matches harvested hunk or exists on disk (when requested / applicable).
 * 3. Verifies every line in `highlightedLines`, `selectableLines`, and numeric `correctLine`
 *    falls strictly within `[startLine, startLine + lines.length - 1]`.
 * 4. Verifies no duplicate option IDs or labels and valid answer indices/IDs.
 * 5. Verifies `explanation` is <= 60 words.
 */
export function verifyDrill(
  candidate: unknown,
  context?: VerifyDrillContext,
): VerificationResult {
  const errors: string[] = [];

  const parsed = MicroDrillSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return { valid: false, errors };
  }

  const drill = parsed.data;
  const { startLine, lines, highlightedLines } = drill.codeSnippet;

  if (lines.length === 0) {
    errors.push('codeSnippet.lines must not be empty');
  }

  const endLine = startLine + lines.length - 1;
  const inRange = (line: number) => line >= startLine && line <= endLine;

  // Check filePath grounding
  if (context?.hunk) {
    const normDrill = drill.filePath.replace(/\\/g, '/');
    const normHunk = context.hunk.filePath.replace(/\\/g, '/');
    if (normDrill !== normHunk) {
      errors.push(`filePath "${drill.filePath}" does not match harvested hunk "${context.hunk.filePath}"`);
    }
  }

  const workspaceToCheck = context?.workspacePath ?? drill.workspacePath;
  if (context?.checkDiskFile && workspaceToCheck) {
    const absPath = path.isAbsolute(drill.filePath)
      ? drill.filePath
      : path.resolve(workspaceToCheck, drill.filePath);
    if (!existsSync(absPath)) {
      errors.push(`Referenced filePath does not exist on disk: ${absPath}`);
    }
  }

  // Check highlightedLines range
  if (highlightedLines) {
    for (const line of highlightedLines) {
      if (!inRange(line)) {
        errors.push(`highlightedLine ${line} is outside snippet range [${startLine}, ${endLine}]`);
      }
    }
  }

  // Check explanation word limit
  const wordCount = countWords(drill.explanation);
  if (wordCount === 0) {
    errors.push('explanation must not be empty');
  } else if (wordCount > MAX_EXPLANATION_WORDS) {
    errors.push(`explanation has ${wordCount} words (max ${MAX_EXPLANATION_WORDS})`);
  }

  // Archetype-specific checks
  switch (drill.type) {
    case 'execution_tracer': {
      const dups = findDuplicates(drill.options);
      if (dups.length > 0) {
        errors.push(`Duplicate execution_tracer options: ${dups.join(', ')}`);
      }
      if (drill.correctOptionIndex < 0 || drill.correctOptionIndex >= drill.options.length) {
        errors.push(`correctOptionIndex ${drill.correctOptionIndex} out of bounds`);
      }
      break;
    }

    case 'invariant_hunter': {
      const seenLines = new Set<number>();
      for (const line of drill.selectableLines) {
        if (!inRange(line)) {
          errors.push(`selectableLine ${line} is outside snippet range [${startLine}, ${endLine}]`);
        }
        if (seenLines.has(line)) {
          errors.push(`Duplicate selectableLine ${line}`);
        }
        seenLines.add(line);
      }
      if (typeof drill.correctLine === 'number') {
        if (!inRange(drill.correctLine)) {
          errors.push(`correctLine ${drill.correctLine} is outside snippet range [${startLine}, ${endLine}]`);
        }
        if (!seenLines.has(drill.correctLine)) {
          errors.push(`correctLine ${drill.correctLine} is not in selectableLines`);
        }
      } else if (drill.correctLine === 'NO_DEFECT' && !drill.allowNoDefectOption) {
        errors.push('correctLine is NO_DEFECT but allowNoDefectOption is false');
      }
      break;
    }

    case 'blast_radius_picker': {
      const idDups = findDuplicates(drill.candidateCallers.map((c) => c.id));
      if (idDups.length > 0) {
        errors.push(`Duplicate candidateCaller IDs: ${idDups.join(', ')}`);
      }
      const labelDups = findDuplicates(drill.candidateCallers.map((c) => c.label));
      if (labelDups.length > 0) {
        errors.push(`Duplicate candidateCaller labels: ${labelDups.join(', ')}`);
      }
      const validIds = new Set(drill.candidateCallers.map((c) => c.id));
      for (const cid of drill.correctCallerIds) {
        if (!validIds.has(cid)) {
          errors.push(`correctCallerId "${cid}" not found in candidateCallers`);
        }
      }
      break;
    }

    case 'diff_intent_match': {
      const dups = findDuplicates(drill.options);
      if (dups.length > 0) {
        errors.push(`Duplicate diff_intent_match options: ${dups.join(', ')}`);
      }
      if (drill.correctOptionIndex < 0 || drill.correctOptionIndex >= drill.options.length) {
        errors.push(`correctOptionIndex ${drill.correctOptionIndex} out of bounds`);
      }
      break;
    }

    case 'edge_case_toggle': {
      const idDups = findDuplicates(drill.cases.map((c) => c.id));
      if (idDups.length > 0) {
        errors.push(`Duplicate edge_case_toggle case IDs: ${idDups.join(', ')}`);
      }
      const labelDups = findDuplicates(drill.cases.map((c) => c.label));
      if (labelDups.length > 0) {
        errors.push(`Duplicate edge_case_toggle case labels: ${labelDups.join(', ')}`);
      }
      const validIds = new Set(drill.cases.map((c) => c.id));
      for (const fid of drill.correctFailingCaseIds) {
        if (!validIds.has(fid)) {
          errors.push(`correctFailingCaseId "${fid}" not found in cases`);
        }
      }
      break;
    }

    case 'execution_order': {
      if (drill.steps.length < 3 || drill.steps.length > 6) {
        errors.push(`execution_order must have 3-6 steps (got ${drill.steps.length})`);
      }
      const idDups = findDuplicates(drill.steps.map((s) => s.id));
      if (idDups.length > 0) {
        errors.push(`Duplicate execution_order step IDs: ${idDups.join(', ')}`);
      }
      const labelDups = findDuplicates(drill.steps.map((s) => s.label));
      if (labelDups.length > 0) {
        errors.push(`Duplicate execution_order step labels: ${labelDups.join(', ')}`);
      }
      const stepIdSet = new Set(drill.steps.map((s) => s.id));
      const orderDups = findDuplicates(drill.correctOrder);
      if (orderDups.length > 0) {
        errors.push(`Duplicate IDs in correctOrder: ${orderDups.join(', ')}`);
      }
      if (drill.correctOrder.length !== drill.steps.length) {
        errors.push(
          `correctOrder length (${drill.correctOrder.length}) must match steps length (${drill.steps.length})`,
        );
      }
      for (const oid of drill.correctOrder) {
        if (!stepIdSet.has(oid)) {
          errors.push(`correctOrder ID "${oid}" not found in steps`);
        }
      }
      const orderSet = new Set(drill.correctOrder);
      for (const s of drill.steps) {
        if (!orderSet.has(s.id)) {
          errors.push(`step ID "${s.id}" is missing from correctOrder`);
        }
      }
      break;
    }
  }

  return errors.length === 0 ? { valid: true, errors: [], drill } : { valid: false, errors };
}
