import path from 'node:path';
import type { DiffLine } from './types.js';

export const MIN_SNIPPET_LINES = 5;
export const MAX_SNIPPET_LINES = 16;

export interface ParsedUnifiedDiff {
  addedLines: DiffLine[];
  removedLines: DiffLine[];
  reconstructedStartLine: number;
  reconstructedLines: string[];
  hunkHeaderContext?: string;
}

export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.ts':
    case '.tsx':
    case '.mts':
    case '.cts':
      return 'typescript';
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return 'javascript';
    case '.py':
      return 'python';
    case '.go':
      return 'go';
    case '.rs':
      return 'rust';
    case '.java':
      return 'java';
    case '.sql':
      return 'sql';
    case '.json':
      return 'json';
    case '.yaml':
    case '.yml':
      return 'yaml';
    default:
      return 'text';
  }
}

/**
 * Parses a unified diff string and returns exact 1-based line numbers
 * for added/removed lines and a reconstructed new-file view of the primary hunk.
 */
export function parseUnifiedDiff(rawDiff: string): ParsedUnifiedDiff {
  const lines = rawDiff.replace(/\r\n/g, '\n').split('\n');
  const addedLines: DiffLine[] = [];
  const removedLines: DiffLine[] = [];

  let inHunk = false;
  let newLineNum = 1;
  let oldLineNum = 1;

  // Track the first hunk for fallback reconstruction if file isn't on disk
  let firstHunkStartLine = 0;
  let firstHunkDone = false;
  const reconstructedLines: string[] = [];
  let hunkHeaderContext: string | undefined;

  const hunkHeaderRe = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

  for (const raw of lines) {
    const headerMatch = hunkHeaderRe.exec(raw);
    if (headerMatch) {
      if (inHunk && reconstructedLines.length > 0) {
        firstHunkDone = true;
      }
      inHunk = true;
      oldLineNum = Number.parseInt(headerMatch[1] ?? '1', 10);
      newLineNum = Number.parseInt(headerMatch[3] ?? '1', 10);
      if (!firstHunkDone && firstHunkStartLine === 0) {
        firstHunkStartLine = Math.max(1, newLineNum);
        const ctx = (headerMatch[5] ?? '').trim();
        if (ctx) hunkHeaderContext = ctx;
      }
      continue;
    }

    if (!inHunk) continue;
    if (raw.startsWith('\\ No newline at end of file')) continue;
    if (raw.startsWith('diff --git ') || raw.startsWith('--- ') || raw.startsWith('+++ ')) {
      inHunk = false;
      continue;
    }

    if (raw.startsWith('+')) {
      const content = raw.slice(1);
      addedLines.push({ lineNumber: newLineNum, content });
      if (!firstHunkDone) {
        reconstructedLines.push(content);
      }
      newLineNum += 1;
    } else if (raw.startsWith('-')) {
      const content = raw.slice(1);
      removedLines.push({ lineNumber: oldLineNum, content });
      oldLineNum += 1;
    } else if (raw.startsWith(' ')) {
      const content = raw.slice(1);
      if (!firstHunkDone) {
        reconstructedLines.push(content);
      }
      newLineNum += 1;
      oldLineNum += 1;
    }
  }

  return {
    addedLines,
    removedLines,
    reconstructedStartLine: Math.max(1, firstHunkStartLine || 1),
    reconstructedLines,
    hunkHeaderContext,
  };
}

interface ScopeMatch {
  symbolName?: string;
  startIndex: number; // 0-based index into allLines
  endIndex: number; // 0-based inclusive
}

function extractSymbolFromHeader(line: string, language: string): string | undefined {
  const trimmed = line.trim();
  if (language === 'typescript' || language === 'javascript') {
    const fnMatch = /(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (fnMatch) return fnMatch[1];

    const classMatch = /(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (classMatch) return classMatch[1];

    const arrowMatch =
      /(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(
        trimmed,
      );
    if (arrowMatch) return arrowMatch[1];

    const methodMatch =
      /^(?:public|private|protected|static|readonly|async|\s)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/.exec(
        trimmed,
      );
    if (
      methodMatch &&
      methodMatch[1] &&
      !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(methodMatch[1])
    ) {
      return methodMatch[1];
    }
    if (methodMatch && methodMatch[1] === 'constructor') return 'constructor';
  } else if (language === 'python') {
    const pyMatch = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (pyMatch) return pyMatch[1];
  } else if (language === 'go') {
    const goFnMatch = /^func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (goFnMatch) return goFnMatch[1];
    const goTypeMatch = /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/.exec(trimmed);
    if (goTypeMatch) return goTypeMatch[1];
  }
  return undefined;
}

function findEnclosingScopeInLines(
  allLines: string[],
  targetLineIdx: number,
  language: string,
): ScopeMatch | null {
  if (allLines.length === 0) return null;
  const clampedTarget = Math.max(0, Math.min(allLines.length - 1, targetLineIdx));

  if (language === 'python') {
    const targetLine = allLines[clampedTarget] ?? '';
    const targetIndent = targetLine.search(/\S|$/);

    for (let i = clampedTarget; i >= 0; i--) {
      const line = allLines[i] ?? '';
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = line.search(/\S|$/);
      const sym = extractSymbolFromHeader(line, 'python');
      if (sym && (i === clampedTarget || indent < targetIndent)) {
        // Find end of python block
        let endIdx = clampedTarget;
        for (let j = i + 1; j < allLines.length; j++) {
          const nextLine = allLines[j] ?? '';
          if (!nextLine.trim()) continue;
          const nextIndent = nextLine.search(/\S|$/);
          if (nextIndent <= indent) break;
          endIdx = j;
        }
        return { symbolName: sym, startIndex: i, endIndex: endIdx };
      }
    }
    return null;
  }

  // Brace-delimited languages (TS, JS, Go)
  if (language === 'typescript' || language === 'javascript' || language === 'go') {
    let braceBalance = 0;
    for (let i = clampedTarget; i >= 0; i--) {
      const line = allLines[i] ?? '';
      // Count braces backwards: '}' increases depth we need to exit, '{' decreases it
      for (let c = line.length - 1; c >= 0; c--) {
        if (line[c] === '}') braceBalance += 1;
        else if (line[c] === '{') braceBalance -= 1;
      }

      const sym = extractSymbolFromHeader(line, language);
      if (sym && braceBalance <= 0) {
        // Find matching closing brace forward
        let depth = 0;
        let seenOpen = false;
        let endIdx = clampedTarget;
        for (let j = i; j < allLines.length; j++) {
          const fwd = allLines[j] ?? '';
          for (const ch of fwd) {
            if (ch === '{') {
              depth += 1;
              seenOpen = true;
            } else if (ch === '}') {
              depth -= 1;
            }
          }
          endIdx = j;
          if (seenOpen && depth <= 0) break;
        }
        return { symbolName: sym, startIndex: i, endIndex: Math.max(endIdx, clampedTarget) };
      }
    }
  }

  return null;
}

export interface SliceScopeInput {
  filePath: string;
  language: string;
  fileContent?: string;
  rawDiff: string;
  targetLines?: number[];
}

export interface SliceScopeResult {
  symbolName?: string;
  startLine: number;
  lines: string[];
  highlightedLines: number[];
}

/**
 * Extracts a 5-16 line enclosing scope snippet around modified lines with
 * strictly accurate 1-based `startLine` and `highlightedLines`.
 */
export function sliceEnclosingScope(input: SliceScopeInput): SliceScopeResult {
  const parsed = parseUnifiedDiff(input.rawDiff);
  const changedLineNums =
    input.targetLines && input.targetLines.length > 0
      ? [...input.targetLines].sort((a, b) => a - b)
      : parsed.addedLines.map((l) => l.lineNumber).sort((a, b) => a - b);

  // Case 1: Full file content is available
  if (input.fileContent !== undefined && input.fileContent.length > 0) {
    const allLines = input.fileContent.replace(/\r\n/g, '\n').split('\n');
    const primaryLine = changedLineNums[0] ?? parsed.reconstructedStartLine;
    const primaryIdx = Math.max(0, Math.min(allLines.length - 1, primaryLine - 1));
    const scope = findEnclosingScopeInLines(allLines, primaryIdx, input.language);

    let sliceStartIdx: number;
    let sliceEndIdx: number;

    if (scope) {
      const scopeLen = scope.endIndex - scope.startIndex + 1;
      if (scopeLen <= MAX_SNIPPET_LINES) {
        sliceStartIdx = scope.startIndex;
        sliceEndIdx = scope.endIndex;
      } else {
        // Center a window of MAX_SNIPPET_LINES around the primary changed lines,
        // preferring to start at the scope header if primaryIdx is near the top.
        if (primaryIdx - scope.startIndex < MAX_SNIPPET_LINES - 2) {
          sliceStartIdx = scope.startIndex;
          sliceEndIdx = Math.min(allLines.length - 1, sliceStartIdx + MAX_SNIPPET_LINES - 1);
        } else {
          sliceStartIdx = Math.max(scope.startIndex, primaryIdx - Math.floor(MAX_SNIPPET_LINES / 3));
          sliceEndIdx = Math.min(allLines.length - 1, sliceStartIdx + MAX_SNIPPET_LINES - 1);
        }
      }
    } else {
      sliceStartIdx = Math.max(0, primaryIdx - 3);
      sliceEndIdx = Math.min(allLines.length - 1, sliceStartIdx + MAX_SNIPPET_LINES - 1);
    }

    // Ensure at least MIN_SNIPPET_LINES if the file has enough lines
    while (sliceEndIdx - sliceStartIdx + 1 < MIN_SNIPPET_LINES && sliceEndIdx < allLines.length - 1) {
      sliceEndIdx += 1;
    }
    while (sliceEndIdx - sliceStartIdx + 1 < MIN_SNIPPET_LINES && sliceStartIdx > 0) {
      sliceStartIdx -= 1;
    }

    const lines = allLines.slice(sliceStartIdx, sliceEndIdx + 1);
    const startLine = sliceStartIdx + 1;
    const endLine = startLine + lines.length - 1;
    const highlightedLines = changedLineNums.filter((n) => n >= startLine && n <= endLine);

    return {
      symbolName: scope?.symbolName ?? (parsed.hunkHeaderContext ? extractSymbolFromHeader(parsed.hunkHeaderContext, input.language) : undefined),
      startLine,
      lines,
      highlightedLines: highlightedLines.length > 0 ? highlightedLines : [Math.min(Math.max(primaryLine, startLine), endLine)],
    };
  }

  // Case 2: Reconstruct directly from unified diff hunk
  const reconLines = parsed.reconstructedLines;
  const reconStart = parsed.reconstructedStartLine;

  if (reconLines.length === 0) {
    // Fallback if diff had only deletions
    const fallbackLines = parsed.removedLines.slice(0, MAX_SNIPPET_LINES).map((l) => l.content);
    const startLine = parsed.removedLines[0]?.lineNumber ?? 1;
    return {
      symbolName: parsed.hunkHeaderContext
        ? extractSymbolFromHeader(parsed.hunkHeaderContext, input.language)
        : undefined,
      startLine,
      lines: fallbackLines.length > 0 ? fallbackLines : ['// (no lines available)'],
      highlightedLines: [startLine],
    };
  }

  let sliceOffset = 0;
  let sliceLen = reconLines.length;

  if (sliceLen > MAX_SNIPPET_LINES) {
    const firstChanged = changedLineNums[0] ?? reconStart;
    const firstChangedRel = Math.max(0, firstChanged - reconStart);
    sliceOffset = Math.max(0, Math.min(reconLines.length - MAX_SNIPPET_LINES, firstChangedRel - 3));
    sliceLen = MAX_SNIPPET_LINES;
  }

  const lines = reconLines.slice(sliceOffset, sliceOffset + sliceLen);
  const startLine = reconStart + sliceOffset;
  const endLine = startLine + lines.length - 1;
  const highlightedLines = changedLineNums.filter((n) => n >= startLine && n <= endLine);

  // Try to detect symbol name from reconstructed lines or hunk header
  let symbolName: string | undefined;
  for (const line of reconLines) {
    const sym = extractSymbolFromHeader(line, input.language);
    if (sym) {
      symbolName = sym;
      break;
    }
  }
  if (!symbolName && parsed.hunkHeaderContext) {
    symbolName = extractSymbolFromHeader(parsed.hunkHeaderContext, input.language);
  }

  return {
    symbolName,
    startLine,
    lines,
    highlightedLines:
      highlightedLines.length > 0
        ? highlightedLines
        : [Math.min(Math.max(changedLineNums[0] ?? startLine, startLine), endLine)],
  };
}
