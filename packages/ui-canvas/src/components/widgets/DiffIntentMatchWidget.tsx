import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { GitCompareArrows, Check, X } from 'lucide-react';
import type { DiffIntentMatchDrill } from '@codedrill/shared';

interface DiffIntentMatchWidgetProps {
  drill: DiffIntentMatchDrill;
  submitted: boolean;
  disabled?: boolean;
  onSubmit: (correct: boolean, selectedAnswer: unknown) => void;
  onOpenFile?: (filePath: string) => void;
}

export const DiffIntentMatchWidget: React.FC<DiffIntentMatchWidgetProps> = ({
  drill,
  submitted,
  disabled,
  onSubmit,
  onOpenFile,
}) => {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  useEffect(() => {
    setSelectedIdx(null);
  }, [drill.id]);

  useEffect(() => {
    if (submitted || disabled) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key >= '1' && e.key <= '4') {
        const idx = Number(e.key) - 1;
        if (idx < drill.options.length) {
          e.preventDefault();
          setSelectedIdx(idx);
        }
      } else if (e.key === 'Enter' && selectedIdx !== null) {
        e.preventDefault();
        onSubmit(selectedIdx === drill.correctOptionIndex, selectedIdx);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [drill.options.length, drill.correctOptionIndex, selectedIdx, submitted, disabled, onSubmit]);

  const handleConfirm = () => {
    if (selectedIdx === null || submitted) return;
    onSubmit(selectedIdx === drill.correctOptionIndex, selectedIdx);
  };

  const diffLines = drill.diffHunk.split(/\r?\n/);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* Left: Compact Diff Hunk */}
        <div className="rounded-xl border border-slate-700/60 bg-[#0d1320] overflow-hidden flex flex-col">
          <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800 bg-slate-900/70">
            <button
              type="button"
              onClick={() => onOpenFile?.(drill.filePath)}
              className="flex items-center gap-2 text-xs text-slate-300 hover:text-indigo-300 transition-colors cursor-pointer"
            >
              <GitCompareArrows className="w-3.5 h-3.5 text-indigo-400" />
              <span className="font-code">{drill.filePath}</span>
            </button>
            <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
              DIFF HUNK
            </span>
          </div>
          <div className="p-2.5 overflow-x-auto font-code text-[12.5px] leading-6 flex-1">
            {diffLines.map((line, i) => {
              let rowClass = 'text-slate-300';
              if (line.startsWith('@@')) {
                rowClass = 'text-sky-300 bg-sky-500/10 rounded px-1.5';
              } else if (line.startsWith('+') && !line.startsWith('+++')) {
                rowClass = 'text-emerald-200 bg-emerald-500/15 rounded px-1.5';
              } else if (line.startsWith('-') && !line.startsWith('---')) {
                rowClass = 'text-rose-200 bg-rose-500/15 rounded px-1.5';
              }
              return (
                <pre key={i} className={`m-0 whitespace-pre ${rowClass}`}>
                  {line || ' '}
                </pre>
              );
            })}
          </div>
        </div>

        {/* Right: Behavioral Effect Match Cards */}
        <div className="flex flex-col justify-between gap-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Match Behavioral Effect
          </div>
          <div className="space-y-2.5 flex-1">
            {drill.options.map((opt, idx) => {
              const isSelected = selectedIdx === idx;
              const isCorrect = submitted && idx === drill.correctOptionIndex;
              const isWrong = submitted && isSelected && idx !== drill.correctOptionIndex;

              let cardClass =
                'border-slate-700/70 bg-slate-900/70 hover:border-indigo-400/60 hover:bg-slate-800/80 text-slate-200';
              if (isCorrect) {
                cardClass = 'border-emerald-400 bg-emerald-500/15 text-emerald-100';
              } else if (isWrong) {
                cardClass = 'border-rose-400 bg-rose-500/15 text-rose-100';
              } else if (isSelected) {
                cardClass = 'border-indigo-400 bg-indigo-500/20 text-white ring-1 ring-indigo-400/50';
              }

              return (
                <motion.button
                  key={idx}
                  type="button"
                  whileTap={submitted ? undefined : { scale: 0.985 }}
                  disabled={submitted}
                  onClick={() => setSelectedIdx(idx)}
                  className={`w-full flex items-start justify-between gap-3 rounded-xl border p-3 text-left transition-all cursor-pointer disabled:cursor-default ${cardClass}`}
                >
                  <div className="flex items-start gap-2.5">
                    <kbd
                      className={`mt-0.5 w-5 h-5 shrink-0 rounded flex items-center justify-center text-[11px] font-mono font-semibold border ${
                        isSelected
                          ? 'bg-indigo-500 text-white border-indigo-300'
                          : 'bg-slate-950/70 text-slate-400 border-slate-700'
                      }`}
                    >
                      {idx + 1}
                    </kbd>
                    <span className="text-xs leading-relaxed">{opt}</span>
                  </div>
                  {isCorrect && <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />}
                  {isWrong && <X className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />}
                </motion.button>
              );
            })}
          </div>
        </div>
      </div>

      {!submitted && (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={selectedIdx === null}
            onClick={handleConfirm}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white transition-all cursor-pointer disabled:cursor-not-allowed"
          >
            Lock In Match
            <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-black/25 font-mono">Enter</kbd>
          </button>
        </div>
      )}
    </div>
  );
};
