import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { GitFork, Check, X } from 'lucide-react';
import type { BlastRadiusDrill } from '@codedrill/shared';
import { CodeBlock } from '../CodeBlock';

interface BlastRadiusWidgetProps {
  drill: BlastRadiusDrill;
  submitted: boolean;
  disabled?: boolean;
  onSubmit: (correct: boolean, selectedAnswer: unknown) => void;
  onOpenFile?: (filePath: string) => void;
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export const BlastRadiusWidget: React.FC<BlastRadiusWidgetProps> = ({
  drill,
  submitted,
  disabled,
  onSubmit,
  onOpenFile,
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSelectedIds(new Set());
  }, [drill.id]);

  const toggleId = (id: string) => {
    if (submitted) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    if (submitted || disabled) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key >= '1' && e.key <= '4') {
        const idx = Number(e.key) - 1;
        if (idx < drill.candidateCallers.length) {
          e.preventDefault();
          toggleId(drill.candidateCallers[idx].id);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const correctSet = new Set(drill.correctCallerIds);
        onSubmit(setsEqual(selectedIds, correctSet), Array.from(selectedIds));
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [drill.candidateCallers, drill.correctCallerIds, selectedIds, submitted, disabled, onSubmit]);

  const handleConfirm = () => {
    if (submitted) return;
    const correctSet = new Set(drill.correctCallerIds);
    onSubmit(setsEqual(selectedIds, correctSet), Array.from(selectedIds));
  };

  const correctSet = new Set(drill.correctCallerIds);

  return (
    <div className="space-y-4">
      <CodeBlock
        snippet={drill.codeSnippet}
        filePath={drill.filePath}
        symbolName={drill.symbolName}
        onOpenFile={onOpenFile}
      />

      <div className="rounded-xl border border-slate-700/60 bg-slate-950/60 p-4 space-y-3.5">
        <div className="flex flex-col items-center">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-200 font-code text-xs font-semibold">
            <GitFork className="w-3.5 h-3.5 text-amber-400" />
            {drill.changedSymbol}
          </div>
          <div className="h-4 w-px bg-slate-700" />
          <div className="text-[11px] text-slate-400">
            Toggle every affected caller, test, or sibling ({selectedIds.size} selected)
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {drill.candidateCallers.map((cand, idx) => {
            const isSelected = selectedIds.has(cand.id);
            const isCorrectTarget = correctSet.has(cand.id);
            const showGood = submitted && isCorrectTarget && isSelected;
            const showMissed = submitted && isCorrectTarget && !isSelected;
            const showWrong = submitted && !isCorrectTarget && isSelected;

            let chipClass =
              'border-slate-700/70 bg-slate-900/70 hover:border-indigo-400/50 text-slate-200';
            if (showGood) {
              chipClass = 'border-emerald-400 bg-emerald-500/15 text-emerald-100';
            } else if (showMissed) {
              chipClass = 'border-amber-400/80 bg-amber-500/15 text-amber-100 border-dashed';
            } else if (showWrong) {
              chipClass = 'border-rose-400 bg-rose-500/15 text-rose-100';
            } else if (isSelected) {
              chipClass = 'border-indigo-400 bg-indigo-500/20 text-white ring-1 ring-indigo-400/50';
            }

            return (
              <motion.button
                key={cand.id}
                type="button"
                whileTap={submitted ? undefined : { scale: 0.985 }}
                disabled={submitted}
                onClick={() => toggleId(cand.id)}
                className={`flex items-start justify-between gap-2.5 rounded-xl border p-3 text-left transition-all cursor-pointer disabled:cursor-default ${chipClass}`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <kbd
                    className={`mt-0.5 w-5 h-5 shrink-0 rounded flex items-center justify-center text-[11px] font-mono font-semibold border ${
                      isSelected
                        ? 'bg-indigo-500 text-white border-indigo-300'
                        : 'bg-slate-950/70 text-slate-400 border-slate-700'
                    }`}
                  >
                    {idx + 1}
                  </kbd>
                  <div className="min-w-0">
                    <div className="text-xs font-medium leading-snug">{cand.label}</div>
                    {cand.filePath && (
                      <div className="text-[11px] font-code text-slate-400 truncate mt-0.5">
                        {cand.filePath}
                      </div>
                    )}
                  </div>
                </div>
                {showGood && <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />}
                {showWrong && <X className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />}
                {showMissed && (
                  <span className="text-[10px] font-semibold text-amber-300 shrink-0">MISSED</span>
                )}
              </motion.button>
            );
          })}
        </div>
      </div>

      {!submitted && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleConfirm}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 text-white transition-all cursor-pointer"
          >
            Submit Blast Radius
            <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-black/25 font-mono">Enter</kbd>
          </button>
        </div>
      )}
    </div>
  );
};
