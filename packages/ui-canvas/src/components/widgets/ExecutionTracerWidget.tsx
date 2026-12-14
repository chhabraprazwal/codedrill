import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Terminal, Check, X } from 'lucide-react';
import type { ExecutionTracerDrill } from '@codedrill/shared';
import { CodeBlock } from '../CodeBlock';

interface ExecutionTracerWidgetProps {
  drill: ExecutionTracerDrill;
  submitted: boolean;
  disabled?: boolean;
  onSubmit: (correct: boolean, selectedAnswer: unknown) => void;
  onOpenFile?: (filePath: string) => void;
}

export const ExecutionTracerWidget: React.FC<ExecutionTracerWidgetProps> = ({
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-code bg-indigo-500/15 text-indigo-200 border border-indigo-400/35">
          <Terminal className="w-3.5 h-3.5 text-indigo-400" />
          <span className="text-indigo-300/80 font-sans font-medium">Input:</span>
          {drill.inputDescription}
        </span>
      </div>

      <CodeBlock
        snippet={drill.codeSnippet}
        filePath={drill.filePath}
        symbolName={drill.symbolName}
        onOpenFile={onOpenFile}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
              className={`group flex items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition-all cursor-pointer disabled:cursor-default ${cardClass}`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <kbd
                  className={`w-6 h-6 shrink-0 rounded-md flex items-center justify-center text-xs font-mono font-semibold border ${
                    isSelected
                      ? 'bg-indigo-500 text-white border-indigo-300'
                      : 'bg-slate-950/70 text-slate-400 border-slate-700 group-hover:border-indigo-400/50'
                  }`}
                >
                  {idx + 1}
                </kbd>
                <span className="font-code text-sm truncate">{opt}</span>
              </div>
              {isCorrect && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
              {isWrong && <X className="w-4 h-4 text-rose-400 shrink-0" />}
            </motion.button>
          );
        })}
      </div>

      {!submitted && (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={selectedIdx === null}
            onClick={handleConfirm}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 disabled:hover:bg-indigo-500 text-white transition-all cursor-pointer disabled:cursor-not-allowed"
          >
            Check Trace
            <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-black/25 font-mono">Enter</kbd>
          </button>
        </div>
      )}
    </div>
  );
};
