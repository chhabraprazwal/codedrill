import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isSensitiveFile, redactLinesPreserveCount, redactSecrets } from './redactor.js';
import { scoreComprehensionRisk } from './scorer.js';
import { detectLanguage, parseUnifiedDiff, sliceEnclosingScope } from './slicer.js';
import type { HarvestedHunk, HarvestRequest } from './types.js';

const execFileAsync = promisify(execFile);

export * from './types.js';
export {
  isSensitiveFile,
  redactSecrets,
  redactLinesPreserveCount,
  REDACTED_PLACEHOLDER,
} from './redactor.js';
export { scoreComprehensionRisk } from './scorer.js';
export {
  detectLanguage,
  parseUnifiedDiff,
  sliceEnclosingScope,
  MIN_SNIPPET_LINES,
  MAX_SNIPPET_LINES,
} from './slicer.js';

async function getGitDiff(workspacePath: string, filePath: string): Promise<string> {
  const relPath = path.isAbsolute(filePath)
    ? path.relative(workspacePath, filePath)
    : filePath;

  const attempts: string[][] = [
    ['diff', '--unified=5', '--', relPath],
    ['diff', '--cached', '--unified=5', '--', relPath],
    ['diff', 'HEAD', '--unified=5', '--', relPath],
  ];

  for (const args of attempts) {
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd: workspacePath,
        timeout: 4000,
        maxBuffer: 2 * 1024 * 1024,
      });
      if (stdout && stdout.trim().length > 0) {
        return stdout;
      }
    } catch {
      // Try next git diff variant
    }
  }

  return '';
}

async function tryReadFileContent(workspacePath: string, filePath: string): Promise<string | undefined> {
  const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(workspacePath, filePath);
  try {
    return await readFile(absPath, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Full Diff Harvester pipeline:
 * 1. Sensitive file check (.env, private keys -> skip immediately, zero content leaked).
 * 2. Extract git diff (or use provided rawDiff).
 * 3. Slice enclosing scope (5-16 lines, accurate absolute startLine & highlightedLines).
 * 4. Mandatory secret redaction on all output strings before anything leaves the harvester.
 * 5. Deterministic comprehension risk scoring (0-100, or skip).
 */
export async function harvestDiff(req: HarvestRequest): Promise<HarvestedHunk> {
  const language = detectLanguage(req.filePath);
  const commitOrTurnRef = req.commitOrTurnRef ?? 'working-tree';

  // 1. Mandatory .env / sensitive file scrub (never harvest!)
  if (isSensitiveFile(req.filePath)) {
    return {
      workspacePath: req.workspacePath,
      filePath: req.filePath,
      language,
      commitOrTurnRef,
      startLine: 1,
      lines: [],
      highlightedLines: [],
      addedLines: [],
      removedLines: [],
      rawDiff: '',
      riskScore: 0,
      riskFactors: [{ category: 'skip', points: -100, reason: 'Sensitive file (.env or key) scrubbed' }],
      skipped: true,
      skipReason: 'Sensitive file scrubbed',
      redaction: {
        redactedCount: 0,
        categories: ['sensitive_file'],
        skippedEnvFile: true,
      },
    };
  }

  // 2. Obtain raw diff
  const rawDiffUnredacted =
    req.rawDiff !== undefined ? req.rawDiff : await getGitDiff(req.workspacePath, req.filePath);

  // 3. Load file content if not supplied
  const fileContentUnredacted =
    req.fileContent !== undefined
      ? req.fileContent
      : await tryReadFileContent(req.workspacePath, req.filePath);

  // 4. Parse & slice enclosing scope BEFORE redaction so line numbers stay 100% intact,
  //    then redact every single line and diff string before returning!
  const parsed = parseUnifiedDiff(rawDiffUnredacted);
  const sliced = sliceEnclosingScope({
    filePath: req.filePath,
    language,
    fileContent: fileContentUnredacted,
    rawDiff: rawDiffUnredacted,
  });

  // 5. Mandatory secret redaction across ALL outbound text
  const categories = new Set<string>();
  let totalRedacted = 0;

  const redactStr = (s: string): string => {
    const r = redactSecrets(s);
    totalRedacted += r.redactedCount;
    for (const c of r.categories) categories.add(c);
    return r.text;
  };

  const redactedRawDiff = redactStr(rawDiffUnredacted);
  const redactedSnippet = redactLinesPreserveCount(sliced.lines);
  totalRedacted += redactedSnippet.redactedCount;
  for (const c of redactedSnippet.categories) categories.add(c);
  const redactedLines = redactedSnippet.lines;

  const redactedAddedLines = redactLinesPreserveCount(parsed.addedLines.map((l) => l.content));
  totalRedacted += redactedAddedLines.redactedCount;
  for (const c of redactedAddedLines.categories) categories.add(c);
  const redactedAdded = parsed.addedLines.map((l, idx) => ({
    lineNumber: l.lineNumber,
    content: redactedAddedLines.lines[idx] ?? '',
  }));

  const redactedRemovedLines = redactLinesPreserveCount(parsed.removedLines.map((l) => l.content));
  totalRedacted += redactedRemovedLines.redactedCount;
  for (const c of redactedRemovedLines.categories) categories.add(c);
  const redactedRemoved = parsed.removedLines.map((l, idx) => ({
    lineNumber: l.lineNumber,
    content: redactedRemovedLines.lines[idx] ?? '',
  }));

  // 6. Score comprehension risk on redacted diff
  const risk = scoreComprehensionRisk({
    filePath: req.filePath,
    rawDiff: redactedRawDiff,
    addedLines: redactedAdded.map((l) => l.content),
    removedLines: redactedRemoved.map((l) => l.content),
    multiFile: req.multiFile,
  });

  return {
    workspacePath: req.workspacePath,
    filePath: req.filePath,
    language,
    commitOrTurnRef,
    symbolName: sliced.symbolName,
    startLine: sliced.startLine,
    lines: redactedLines,
    highlightedLines: sliced.highlightedLines,
    addedLines: redactedAdded,
    removedLines: redactedRemoved,
    rawDiff: redactedRawDiff,
    riskScore: risk.riskScore,
    riskFactors: risk.factors,
    skipped: risk.skipped,
    skipReason: risk.skipReason,
    redaction: {
      redactedCount: totalRedacted,
      categories: Array.from(categories),
      skippedEnvFile: false,
    },
  };
}
