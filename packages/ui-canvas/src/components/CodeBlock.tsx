import React from 'react';
import type { CodeSnippet } from '@codedrill/shared';
import { FileCode2 } from 'lucide-react';
import { tokenizeLine } from '../lib/highlight';

interface CodeBlockProps {
  snippet: CodeSnippet;
  filePath: string;
  symbolName?: string;
  selectableLines?: number[];
  selectedLine?: number | null;
  correctLine?: number | 'NO_DEFECT' | null;
  submitted?: boolean;
  onSelectLine?: (lineNumber: number) => void;
  onOpenFile?: (filePath: string) => void;
}

export const CodeBlock: React.FC<CodeBlockProps> = ({
  snippet,
  filePath,
  symbolName,
  selectableLines,
  selectedLine,
  correctLine,
  submitted,
  onSelectLine,
  onOpenFile,
}) => {
  const selectableSet = new Set(selectableLines ?? []);
  const highlightedSet = new Set(snippet.highlightedLines ?? []);

  return (
    <div className="rounded-xl border border-slate-700/60 bg-[#0d1320] overflow-hidden shadow-inner">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800/80 bg-slate-900/70">
        <button
          type="button"
          onClick={() => onOpenFile?.(filePath)}
          className="flex items-center gap-2 text-xs text-slate-300 hover:text-indigo-300 transition-colors cursor-pointer"
          title="Open file in editor"
        >
          <FileCode2 className="w-3.5 h-3.5 text-indigo-400" />
          <span className="font-code">{filePath}</span>
          <span className="text-slate-500">:{snippet.startLine}</span>
        </button>
        <div className="flex items-center gap-2">
          {symbolName && (
            <span className="text-[11px] font-code px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
              {symbolName}
            </span>
          )}
          <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
            {snippet.language}
          </span>
        </div>
      </div>

      <div className="py-2 overflow-x-auto font-code text-[13px] leading-6">
        {snippet.lines.map((line, idx) => {
          const lineNumber = snippet.startLine + idx;
          const isSelectable = selectableSet.has(lineNumber);
          const isSelected = selectedLine === lineNumber;
          const isHighlighted = highlightedSet.has(lineNumber);
          const isCorrectLine = submitted && correctLine === lineNumber;
          const isWrongSelection = submitted && isSelected && correctLine !== lineNumber;

          let rowBg = '';
          if (isCorrectLine) {
            rowBg = 'bg-emerald-500/20 border-l-2 border-emerald-400';
          } else if (isWrongSelection) {
            rowBg = 'bg-rose-500/20 border-l-2 border-rose-400';
          } else if (isSelected) {
            rowBg = 'bg-indigo-500/25 border-l-2 border-indigo-400';
          } else if (isSelectable && !submitted) {
            rowBg = 'hover:bg-indigo-500/15 cursor-pointer border-l-2 border-indigo-500/40';
          } else if (isHighlighted) {
            rowBg = 'bg-amber-500/10 border-l-2 border-amber-400/50';
          } else {
            rowBg = 'border-l-2 border-transparent';
          }

          const selectableIndex = selectableLines ? selectableLines.indexOf(lineNumber) : -1;

          return (
            <div
              key={lineNumber}
              role={isSelectable ? 'button' : undefined}
              tabIndex={isSelectable && !submitted ? 0 : undefined}
              onClick={() => {
                if (isSelectable && !submitted && onSelectLine) {
                  onSelectLine(lineNumber);
                }
              }}
              onKeyDown={(e) => {
                if (isSelectable && !submitted && onSelectLine && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  onSelectLine(lineNumber);
                }
              }}
              className={`flex items-start px-3 py-0.5 transition-colors select-none ${rowBg}`}
            >
              <span className="w-10 shrink-0 text-right pr-3 text-xs text-slate-500 tabular-nums flex items-center justify-end gap-1">
                {isSelectable && selectableIndex >= 0 && selectableIndex < 4 && (
                  <span className="inline-flex items-center justify-center w-4 h-4 rounded text-[10px] bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 font-sans font-semibold">
                    {selectableIndex + 1}
                  </span>
                )}
                {lineNumber}
              </span>
              <pre className="m-0 whitespace-pre">
                {tokenizeLine(line).map((tok, i) => (
                  <span key={i} className={tok.className}>
                    {tok.text}
                  </span>
                ))}
              </pre>
            </div>
          );
        })}
      </div>
    </div>
  );
};
