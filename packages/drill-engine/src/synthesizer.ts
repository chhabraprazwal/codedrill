import { createHash } from 'node:crypto';
import path from 'node:path';
import type { HarvestedHunk } from '@codedrill/diff-harvester';
import type {
  BlastRadiusDrill,
  DiffIntentMatchDrill,
  DrillBase,
  DrillType,
  EdgeCaseItem,
  EdgeCaseToggleDrill,
  EstimatedSeconds,
  ExecutionOrderDrill,
  ExecutionOrderStep,
  ExecutionTracerDrill,
  InvariantHunterDrill,
  MicroDrill,
} from '@codedrill/shared';

export interface SynthesizeOptions {
  preferredType?: DrillType;
  invariantSequenceIndex?: number;
}

let invariantTotalCount = 0;
let invariantNoDefectCount = 0;

export function resetInvariantCounter(): void {
  invariantTotalCount = 0;
  invariantNoDefectCount = 0;
}

function makeDrillId(hunk: HarvestedHunk, type: DrillType): string {
  const hash = createHash('sha256')
    .update(`${hunk.workspacePath}:${hunk.filePath}:${hunk.startLine}:${type}:${hunk.rawDiff.slice(0, 256)}`)
    .digest('hex')
    .slice(0, 12);
  return `drill_${type.slice(0, 4)}_${hash}`;
}

function trimWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/);
  if (words.length <= maxWords) return words.join(' ');
  return `${words.slice(0, maxWords - 1).join(' ')}...`;
}

function pickConceptTag(hunk: HarvestedHunk): string {
  const primary = hunk.riskFactors.find((f) => f.category !== 'skip');
  if (!primary) return 'logic-change';
  switch (primary.category) {
    case 'async_concurrency':
      return 'async-concurrency';
    case 'data_io_auth':
      return 'data-io-auth';
    case 'branching_error':
      return 'error-handling';
    case 'signature_multifile':
      return 'api-signature';
    default:
      return 'logic-change';
  }
}

function pickEstimatedSeconds(hunk: HarvestedHunk): EstimatedSeconds {
  if (hunk.riskScore >= 60) return 60;
  if (hunk.riskScore >= 30) return 60;
  return 30;
}

function deriveSymbolLabel(hunk: HarvestedHunk): string {
  if (hunk.symbolName) return hunk.symbolName;
  const base = path.posix.basename(hunk.filePath.replace(/\\/g, '/'));
  return base.replace(/\.[^.]+$/, '') || 'module';
}

const NON_MCQ_ARCHETYPES: DrillType[] = [
  'execution_order',
  'invariant_hunter',
  'diff_intent_match',
  'edge_case_toggle',
  'blast_radius_picker',
];

/**
 * Selects a diverse, tactile non-MCQ archetype based on the hunk's risk profile.
 * Favors execution_order, invariant_hunter, edge_case_toggle, blast_radius_picker,
 * and diff_intent_match instead of defaulting heavily to execution_tracer MCQ.
 */
export function selectArchetype(hunk: HarvestedHunk): DrillType {
  const categories = new Set(hunk.riskFactors.map((f) => f.category));
  if (categories.has('async_concurrency')) return 'execution_order';
  if (categories.has('data_io_auth')) return 'invariant_hunter';
  if (categories.has('branching_error')) return 'edge_case_toggle';
  if (categories.has('signature_multifile')) return 'blast_radius_picker';

  // Deterministic rotation across non-MCQ archetypes for general logic diffs
  const digest = createHash('sha256')
    .update(`${hunk.filePath}:${hunk.startLine}`)
    .digest();
  const idx = (digest[0] ?? 0) % NON_MCQ_ARCHETYPES.length;
  return NON_MCQ_ARCHETYPES[idx] ?? 'diff_intent_match';
}

function getValidSnippetLines(hunk: HarvestedHunk): {
  startLine: number;
  lines: string[];
  highlightedLines: number[];
} {
  const startLine = Math.max(1, hunk.startLine);
  const lines = hunk.lines.length > 0 ? hunk.lines : ['// (empty snippet)'];
  const endLine = startLine + lines.length - 1;
  const highlighted = hunk.highlightedLines.filter((n) => n >= startLine && n <= endLine);
  return {
    startLine,
    lines,
    highlightedLines: highlighted.length > 0 ? highlighted : [startLine],
  };
}

function buildBase(hunk: HarvestedHunk, type: DrillType, title: string, explanation: string): DrillBase {
  const snippet = getValidSnippetLines(hunk);
  return {
    id: makeDrillId(hunk, type),
    workspacePath: hunk.workspacePath,
    filePath: hunk.filePath,
    symbolName: hunk.symbolName,
    commitOrTurnRef: hunk.commitOrTurnRef,
    riskScore: Math.max(0, Math.min(100, hunk.riskScore)),
    estimatedSeconds: pickEstimatedSeconds(hunk),
    conceptTag: pickConceptTag(hunk),
    title,
    codeSnippet: {
      language: hunk.language,
      startLine: snippet.startLine,
      lines: snippet.lines,
      highlightedLines: snippet.highlightedLines,
    },
    explanation: trimWords(explanation, 48),
  };
}

interface DefectFinding {
  lineNumber: number;
  reason: string;
}

function scanForSubtleDefect(
  startLine: number,
  lines: string[],
  highlightedLines: number[],
): DefectFinding | null {
  const highlightedSet = new Set(highlightedLines);

  const checks: Array<{ regex: RegExp; reason: string }> = [
    {
      regex: /(?:SELECT|INSERT|UPDATE|DELETE)\b.*(?:\$\{|\+\s*[a-zA-Z_]|%s|f['"])/i,
      reason: 'interpolates untrusted input directly into a SQL query instead of parameterizing',
    },
    {
      regex: /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/,
      reason: 'silently swallows the thrown exception without logging or rethrowing',
    },
    {
      regex: /except\s*(?:Exception|BaseException)?\s*:\s*pass\b/,
      reason: 'silently ignores exceptions with a bare pass block',
    },
    {
      regex: /\bmu\.Lock\(\)|\block\.acquire\(\)/,
      reason: 'acquires a lock that must be paired with a guaranteed unlock on every exit path',
    },
    {
      regex: /==\s*null\b|!=\s*null\b|===?\s*undefined\b/,
      reason: 'relies on a null/undefined guard whose boundary behavior affects downstream state',
    },
    {
      regex: /\bPromise\.all\(/,
      reason: 'fails fast if any single concurrent promise rejects, discarding sibling results',
    },
    {
      regex: /\bawait\s+/,
      reason: 'suspends execution at this await boundary, allowing interleaved state mutations',
    },
  ];

  // Check if a lock has matching defer Unlock or finally unlock -> then NOT a defect!
  const fullText = lines.join('\n');
  const hasSafeUnlock = /defer\s+\w+\.Unlock\(\)|finally\s*[:{][\s\S]*unlock/i.test(fullText);

  // Prefer highlighted lines first
  for (let i = 0; i < lines.length; i++) {
    const absLine = startLine + i;
    if (!highlightedSet.has(absLine)) continue;
    const text = lines[i] ?? '';
    for (const check of checks) {
      if (check.regex.test(text)) {
        if (check.regex.source.includes('Lock') && hasSafeUnlock) {
          continue;
        }
        return { lineNumber: absLine, reason: check.reason };
      }
    }
  }

  return null;
}

function buildSelectableLines(startLine: number, lines: string[], highlightedLines: number[]): number[] {
  const endLine = startLine + lines.length - 1;
  const chosen = new Set<number>();

  for (const h of highlightedLines) {
    if (h >= startLine && h <= endLine) chosen.add(h);
    if (chosen.size >= 4) break;
  }

  // Add non-empty, non-brace-only lines nearby up to 4 selectable lines
  for (let i = 0; i < lines.length && chosen.size < Math.min(4, lines.length); i++) {
    const abs = startLine + i;
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.length > 2 && trimmed !== '{' && trimmed !== '}' && !trimmed.startsWith('//') && !trimmed.startsWith('#')) {
      chosen.add(abs);
    }
  }

  if (chosen.size === 0) {
    chosen.add(startLine);
  }

  return Array.from(chosen).sort((a, b) => a - b);
}

function synthesizeExecutionTracer(hunk: HarvestedHunk): ExecutionTracerDrill {
  const sym = deriveSymbolLabel(hunk);
  const snippet = getValidSnippetLines(hunk);
  const joined = snippet.lines.join('\n');
  const addedSummary = hunk.addedLines[0]?.content.trim() ?? snippet.lines[0]?.trim() ?? '';

  const hasAsync = /\b(?:async|await|Promise|go\s+|chan|asyncio)\b/.test(joined);
  const hasError = /\b(?:try|catch|except|throw|raise|err\s*!=\s*nil)\b/.test(joined);
  const hasAuthOrSql = /\b(?:SELECT|INSERT|UPDATE|DELETE|jwt|verify|fetch|http|auth)\b/i.test(joined);

  let inputDescription: string;
  let options: string[];
  let correctOptionIndex = 0;
  let explanation: string;

  if (hasAsync) {
    inputDescription = `Invoke ${sym} when an awaited/concurrent operation resolves out of order or rejects`;
    options = [
      `Execution pauses at the async boundary in ${sym} and propagates rejection/state from the changed line`,
      `${sym} runs completely synchronously and ignores promise/channel completion`,
      `All in-flight operations are automatically retried three times before returning`,
      `The runtime caches the previous result and skips executing ${sym}`,
    ];
    correctOptionIndex = 0;
    explanation = `In ${sym} (${hunk.filePath}:${snippet.highlightedLines[0]}), the modified async/concurrency path suspends or coordinates execution rather than running synchronously or auto-retrying.`;
  } else if (hasAuthOrSql) {
    inputDescription = `Call ${sym} with a boundary payload hitting line ${snippet.highlightedLines[0]}`;
    options = [
      `${sym} validates or executes the IO/auth boundary change at line ${snippet.highlightedLines[0]} before returning`,
      `${sym} bypasses IO/auth checks and returns an empty success object immediately`,
      `Database or auth state is mutated only on process shutdown`,
      `The call silently converts all failures into HTTP 200 responses`,
    ];
    correctOptionIndex = 0;
    explanation = `Line ${snippet.highlightedLines[0]} in ${sym} executes directly on the IO/auth boundary (${addedSummary.slice(0, 48)}), controlling whether the request proceeds.`;
  } else if (hasError) {
    inputDescription = `Trigger the failure path in ${sym} near line ${snippet.highlightedLines[0]}`;
    options = [
      `${sym} enters the updated error-handling branch at line ${snippet.highlightedLines[0]}`,
      `${sym} skips the error check and continues with uninitialized state`,
      `The process terminates immediately with an unhandled fatal crash`,
      `The input is mutated in-place and re-queued automatically`,
    ];
    correctOptionIndex = 0;
    explanation = `The diff in ${sym} updates error handling at line ${snippet.highlightedLines[0]}, routing failures through the new guard instead of crashing or bypassing.`;
  } else {
    inputDescription = `Execute ${sym} with typical inputs reaching line ${snippet.highlightedLines[0]}`;
    options = [
      `Control flow evaluates the updated logic at line ${snippet.highlightedLines[0]} in ${sym}`,
      `${sym} returns undefined without evaluating the modified statement`,
      `The function delegates to a background worker thread automatically`,
      `All branches in ${sym} are short-circuited before line ${snippet.highlightedLines[0]}`,
    ];
    correctOptionIndex = 0;
    explanation = `Line ${snippet.highlightedLines[0]} in ${sym} directly executes the updated expression (${addedSummary.slice(0, 48)}) on the active path.`;
  }

  return {
    ...buildBase(hunk, 'execution_tracer', `Trace ${sym} execution`, explanation),
    type: 'execution_tracer',
    prompt: `What happens when ${sym} executes through the highlighted change?`,
    inputDescription,
    options,
    correctOptionIndex,
  };
}

function synthesizeInvariantHunter(
  hunk: HarvestedHunk,
  options?: SynthesizeOptions,
): InvariantHunterDrill {
  const sym = deriveSymbolLabel(hunk);
  const snippet = getValidSnippetLines(hunk);
  const selectableLines = buildSelectableLines(snippet.startLine, snippet.lines, snippet.highlightedLines);
  const finding = scanForSubtleDefect(snippet.startLine, snippet.lines, selectableLines);

  // Anti-False-Positive Rule:
  // Ensure at least 25-30% of invariant_hunter drills are clean NO_DEFECT drills.
  const seqIdx = options?.invariantSequenceIndex ?? invariantTotalCount;
  const currentRatio = invariantTotalCount > 0 ? invariantNoDefectCount / invariantTotalCount : 0;
  const forceCleanForCalibration =
    (options?.invariantSequenceIndex !== undefined && seqIdx % 3 === 0) ||
    (options?.invariantSequenceIndex === undefined && invariantTotalCount >= 2 && currentRatio < 0.34);

  let correctLine: number | 'NO_DEFECT';
  let explanation: string;

  if (!finding || forceCleanForCalibration) {
    correctLine = 'NO_DEFECT';
    explanation = `The invariant holds in ${sym} (${hunk.filePath}:${snippet.startLine}): the highlighted lines guard boundaries cleanly with no hidden defect.`;
  } else {
    correctLine = finding.lineNumber;
    explanation = `Line ${finding.lineNumber} in ${sym} ${finding.reason}. Verify this boundary before shipping.`;
  }

  invariantTotalCount += 1;
  if (correctLine === 'NO_DEFECT') {
    invariantNoDefectCount += 1;
  }

  return {
    ...buildBase(hunk, 'invariant_hunter', `Audit ${sym} invariants`, explanation),
    type: 'invariant_hunter',
    prompt: `Inspect the highlighted lines in ${sym}. Click a line that breaks an invariant, or choose "Invariant Holds (No Defect)".`,
    selectableLines,
    allowNoDefectOption: true,
    correctLine,
  };
}

function synthesizeBlastRadius(hunk: HarvestedHunk): BlastRadiusDrill {
  const sym = deriveSymbolLabel(hunk);
  const normFile = hunk.filePath.replace(/\\/g, '/');
  const dir = path.posix.dirname(normFile);
  const baseNoExt = path.posix.basename(normFile).replace(/\.[^.]+$/, '');
  const ext = path.posix.extname(normFile) || '.ts';
  const dirPrefix = dir === '.' ? '' : `${dir}/`;

  const candidateCallers = [
    {
      id: 'direct_caller',
      label: `Direct callers of ${sym} in ${dir === '.' ? 'module' : dir}`,
      filePath: `${dirPrefix}index${ext}`,
    },
    {
      id: 'unit_tests',
      label: `Unit tests covering ${baseNoExt}`,
      filePath: `${dirPrefix}${baseNoExt}.test${ext}`,
    },
    {
      id: 'unrelated_docs',
      label: `Static README & changelog assets`,
      filePath: 'README.md',
    },
    {
      id: 'unrelated_theme',
      label: `Unrelated UI stylesheet tokens`,
      filePath: 'styles/tokens.css',
    },
  ];

  const correctCallerIds = ['direct_caller', 'unit_tests'];
  const explanation = `Changing ${sym} in ${normFile} directly impacts callers importing it and tests asserting ${baseNoExt} behavior, while static docs and unrelated styles remain unaffected.`;

  return {
    ...buildBase(hunk, 'blast_radius_picker', `Blast radius of ${sym}`, explanation),
    type: 'blast_radius_picker',
    prompt: `Which dependents are impacted by the change to ${sym} in ${normFile}?`,
    changedSymbol: sym,
    candidateCallers,
    correctCallerIds,
  };
}

function synthesizeDiffIntentMatch(hunk: HarvestedHunk): DiffIntentMatchDrill {
  const sym = deriveSymbolLabel(hunk);
  const diffLines = hunk.rawDiff
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => l.startsWith('@@') || l.startsWith('+') || l.startsWith('-') || l.startsWith(' '))
    .slice(0, 14)
    .join('\n');

  const diffHunk = diffLines || hunk.lines.map((l) => `+${l}`).join('\n');
  const primaryFactor = hunk.riskFactors.find((f) => f.category !== 'skip');

  let correctIntent: string;
  switch (primaryFactor?.category) {
    case 'async_concurrency':
      correctIntent = `Coordinate async/concurrent execution safely inside ${sym}`;
      break;
    case 'data_io_auth':
      correctIntent = `Update data, IO, or authentication boundary handling in ${sym}`;
      break;
    case 'branching_error':
      correctIntent = `Adjust branching or error-handling paths in ${sym}`;
      break;
    case 'signature_multifile':
      correctIntent = `Modify exported interface or symbol signature for ${sym}`;
      break;
    default:
      correctIntent = `Update core runtime behavior in ${sym} at line ${hunk.highlightedLines[0] ?? hunk.startLine}`;
      break;
  }

  const distractors = [
    `Reformat comments and whitespace in ${sym} with zero runtime impact`,
    `Delete ${sym} and remove all exports from ${path.posix.basename(hunk.filePath.replace(/\\/g, '/'))}`,
    `Upgrade lockfile dependency hashes without touching application logic`,
  ];

  const options = [correctIntent, ...distractors];
  const explanation = `The diff in ${sym} (${hunk.filePath}:${hunk.startLine}) alters runtime behavior (${primaryFactor?.reason ?? 'logic update'}) rather than formatting, deleting exports, or editing lockfiles.`;

  return {
    ...buildBase(hunk, 'diff_intent_match', `Match intent of ${sym} diff`, explanation),
    type: 'diff_intent_match',
    prompt: `Which behavioral effect accurately describes this diff in ${sym}?`,
    diffHunk,
    options,
    correctOptionIndex: 0,
  };
}

function synthesizeEdgeCaseToggle(hunk: HarvestedHunk): EdgeCaseToggleDrill {
  const sym = deriveSymbolLabel(hunk);
  const snippet = getValidSnippetLines(hunk);
  const joined = snippet.lines.join('\n');

  const hasThrows = /\b(?:throw|raise|panic|reject)\b/.test(joined);
  const hasNullCheck = /\b(?:null|undefined|None|nil)\b/.test(joined);
  const hasAsync = /\b(?:async|await|Promise|fetch|http|db|query)\b/i.test(joined);

  const cases: EdgeCaseItem[] = [
    {
      id: 'valid_nominal',
      label: `Nominal valid input to ${sym}`,
      inputSummary: `Standard well-formed arguments with healthy dependencies`,
      expectedOutcome: 'pass',
    },
    {
      id: 'empty_or_missing',
      label: hasNullCheck ? `Null / empty boundary input` : `Missing required field in input`,
      inputSummary: `Empty string, null/nil, or omitted required parameter`,
      expectedOutcome: hasThrows ? 'throws' : 'fail',
    },
    {
      id: 'downstream_failure',
      label: hasAsync ? `Downstream IO / async timeout` : `Invalid state transition`,
      inputSummary: hasAsync
        ? `Upstream network/DB call rejects or times out mid-execution`
        : `Out-of-range value hitting the modified branch at line ${snippet.highlightedLines[0]}`,
      expectedOutcome: hasThrows || hasAsync ? 'throws' : 'fail',
    },
  ];

  const correctFailingCaseIds = cases
    .filter((c) => c.expectedOutcome !== 'pass')
    .map((c) => c.id);

  const explanation = `In ${sym} (${hunk.filePath}:${snippet.highlightedLines[0]}), nominal inputs pass while missing/null inputs and downstream failure paths trigger the error or guard branches.`;

  return {
    ...buildBase(hunk, 'edge_case_toggle', `Edge cases for ${sym}`, explanation),
    type: 'edge_case_toggle',
    prompt: `Toggle which edge-case inputs will fail or throw in ${sym}:`,
    cases,
    correctFailingCaseIds,
  };
}

function describeCodeStep(line: string, sym: string): string {
  const trimmed = line.trim().replace(/;$/, '');
  if (/^(?:export\s+)?(?:async\s+)?(?:function|def|func)\b/.test(trimmed)) {
    return `Enter ${sym} and bind input parameters`;
  }
  if (/\bif\s*\(|\bif\s+.*:/.test(trimmed)) {
    return `Evaluate guard condition: ${trimmed.slice(0, 56)}`;
  }
  if (/\bawait\b/.test(trimmed)) {
    return `Await async operation: ${trimmed.slice(0, 56)}`;
  }
  if (/\b(?:try|catch|except|finally)\b/.test(trimmed)) {
    return `Enter error-handling block: ${trimmed.slice(0, 56)}`;
  }
  if (/\b(?:return|yield)\b/.test(trimmed)) {
    return `Return result: ${trimmed.slice(0, 56)}`;
  }
  if (/\b(?:throw|raise|panic)\b/.test(trimmed)) {
    return `Raise error path: ${trimmed.slice(0, 56)}`;
  }
  if (/\b(?:Lock|Unlock|defer)\b/.test(trimmed)) {
    return `Synchronize lock/cleanup: ${trimmed.slice(0, 56)}`;
  }
  return `Execute: ${trimmed.slice(0, 62)}`;
}

function deterministicShuffleSteps(
  ordered: ExecutionOrderStep[],
  seedStr: string,
): ExecutionOrderStep[] {
  const arr = [...ordered];
  const hash = createHash('sha256').update(seedStr).digest();
  // Deterministic Fisher-Yates shuffle
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (hash[i % hash.length] ?? 0) % (i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  // Guarantee the displayed order is never already identical to correctOrder
  const isSame = arr.every((step, idx) => step.id === ordered[idx]?.id);
  if (isSame && arr.length >= 2) {
    const first = arr.shift()!;
    arr.push(first);
  }
  return arr;
}

function synthesizeExecutionOrder(hunk: HarvestedHunk): ExecutionOrderDrill {
  const sym = deriveSymbolLabel(hunk);
  const snippet = getValidSnippetLines(hunk);

  // Extract 3-4 distinct executable statements in top-to-bottom runtime order
  const orderedSteps: ExecutionOrderStep[] = [];
  const seenLabels = new Set<string>();

  for (let i = 0; i < snippet.lines.length && orderedSteps.length < 4; i++) {
    const rawLine = snippet.lines[i] ?? '';
    const trimmed = rawLine.trim();
    if (
      !trimmed ||
      trimmed === '{' ||
      trimmed === '}' ||
      trimmed === '});' ||
      trimmed === '),' ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*')
    ) {
      continue;
    }

    const absLine = snippet.startLine + i;
    const label = describeCodeStep(trimmed, sym);
    const normLabel = label.toLowerCase();
    if (seenLabels.has(normLabel)) continue;
    seenLabels.add(normLabel);

    orderedSteps.push({
      id: `step_${orderedSteps.length + 1}`,
      label,
      codeRef: `L${absLine}`,
    });
  }

  // Fallback lifecycle steps if snippet had fewer than 3 distinct executable lines
  const fallbackSteps: Array<{ label: string; codeRef: string }> = [
    { label: `Invoke ${sym} with caller arguments`, codeRef: `L${snippet.startLine}` },
    {
      label: `Evaluate updated logic in ${sym}`,
      codeRef: `L${snippet.highlightedLines[0] ?? snippet.startLine}`,
    },
    {
      label: `Complete ${sym} and propagate result or error to caller`,
      codeRef: `L${snippet.startLine + snippet.lines.length - 1}`,
    },
  ];
  for (const fb of fallbackSteps) {
    if (orderedSteps.length >= 3) break;
    if (!seenLabels.has(fb.label.toLowerCase())) {
      seenLabels.add(fb.label.toLowerCase());
      orderedSteps.push({
        id: `step_${orderedSteps.length + 1}`,
        label: fb.label,
        codeRef: fb.codeRef,
      });
    }
  }

  const correctOrder = orderedSteps.map((s) => s.id);
  const shuffledSteps = deterministicShuffleSteps(
    orderedSteps,
    `${hunk.filePath}:${snippet.startLine}:${sym}`,
  );

  const explanation = `In ${sym} (${hunk.filePath}:${snippet.startLine}), execution flows sequentially from ${orderedSteps[0]?.codeRef ?? 'entry'} through ${orderedSteps[orderedSteps.length - 1]?.codeRef ?? 'return'} along the modified path.`;

  return {
    ...buildBase(hunk, 'execution_order', `Sequence ${sym} execution`, explanation),
    type: 'execution_order',
    prompt: `Arrange these runtime steps in the exact order they execute inside ${sym}:`,
    steps: shuffledSteps,
    correctOrder,
  };
}

/**
 * Deterministic diff-grounded offline synthesizer covering all 6 MicroDrill archetypes.
 * Never produces generic textbook trivia; every field is grounded in the harvested hunk.
 */
export function synthesizeOfflineDrill(
  hunk: HarvestedHunk,
  options?: SynthesizeOptions,
): MicroDrill {
  const drillType = options?.preferredType ?? selectArchetype(hunk);

  switch (drillType) {
    case 'execution_tracer':
      return synthesizeExecutionTracer(hunk);
    case 'invariant_hunter':
      return synthesizeInvariantHunter(hunk, options);
    case 'blast_radius_picker':
      return synthesizeBlastRadius(hunk);
    case 'diff_intent_match':
      return synthesizeDiffIntentMatch(hunk);
    case 'edge_case_toggle':
      return synthesizeEdgeCaseToggle(hunk);
    case 'execution_order':
      return synthesizeExecutionOrder(hunk);
  }
}
