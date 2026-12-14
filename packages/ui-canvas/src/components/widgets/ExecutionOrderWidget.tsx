import React, { useEffect, useState } from 'react';
import { motion, Reorder } from 'framer-motion';
import {
  ArrowUp,
  ArrowDown,
  GripVertical,
  Check,
  X,
  ListOrdered,
} from 'lucide-react';
import type { ExecutionOrderDrill, ExecutionOrderStep } from '@codedrill/shared';
import { CodeBlock } from '../CodeBlock';

interface ExecutionOrderWidgetProps {
  drill: ExecutionOrderDrill;
  submitted: boolean;
  disabled?: boolean;
  onSubmit: (correct: boolean, selectedAnswer: unknown) => void;
  onOpenFile?: (filePath: string) => void;
}

export const ExecutionOrderWidget: React.FC<ExecutionOrderWidgetProps> = ({
  drill,
  submitted,
  disabled,
  onSubmit,
  onOpenFile,
}) => {
  const [orderedSteps, setOrderedSteps] = useState<ExecutionOrderStep[]>(drill.steps);
  const [focusedIdx, setFocusedIdx] = useState<number>(0);

  useEffect(() => {
    setOrderedSteps(drill.steps);
    setFocusedIdx(0);
  }, [drill.id, drill.steps]);

  const moveStep = (fromIdx: number, toIdx: number) => {
    if (submitted) return;
    if (toIdx < 0 || toIdx >= orderedSteps.length) return;
    setOrderedSteps((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
    setFocusedIdx(toIdx);
  };

  const handleConfirm = () => {
    if (submitted) return;
    const submittedOrder = orderedSteps.map((s) => s.id);
    const isExact =
      submittedOrder.length === drill.correctOrder.length &&
      submittedOrder.every((id, idx) => id === drill.correctOrder[idx]);
    onSubmit(isExact, submittedOrder);
  };

  useEffect(() => {
    if (submitted || disabled) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key >= '1' && e.key <= '6') {
        const idx = Number(e.key) - 1;
        if (idx < orderedSteps.length) {
          e.preventDefault();
          setFocusedIdx(idx);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveStep(focusedIdx, focusedIdx - 1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveStep(focusedIdx, focusedIdx + 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleConfirm();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [orderedSteps, focusedIdx, submitted, disabled]);

  return (
    <div className="space-y-4">
      <CodeBlock
        snippet={drill.codeSnippet}
        filePath={drill.filePath}
        symbolName={drill.symbolName}
        onOpenFile={onOpenFile}
      />

      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <ListOrdered className="w-3.5 h-3.5 text-indigo-400" />
            Drag steps or use <kbd className="px-1 rounded bg-slate-900 border border-slate-700 font-mono text-slate-300">↑</kbd>{' '}
            <kbd className="px-1 rounded bg-slate-900 border border-slate-700 font-mono text-slate-300">↓</kbd> to arrange exact runtime order
          </span>
          <span className="text-[11px] text-slate-500">Top = executes first</span>
        </div>

        <Reorder.Group
          axis="y"
          values={orderedSteps}
          onReorder={(next) => {
            if (!submitted) setOrderedSteps(next);
          }}
          className="space-y-2"
        >
          {orderedSteps.map((step, idx) => {
            const expectedIdx = drill.correctOrder.indexOf(step.id);
            const isCorrectPos = submitted && expectedIdx === idx;
            const isWrongPos = submitted && expectedIdx !== idx;
            const isFocused = !submitted && focusedIdx === idx;

            let cardClass =
              'border-slate-700/70 bg-slate-900/80 hover:border-indigo-400/50 text-slate-100';
            if (isCorrectPos) {
              cardClass = 'border-emerald-400 bg-emerald-500/15 text-emerald-50';
            } else if (isWrongPos) {
              cardClass = 'border-rose-400 bg-rose-500/15 text-rose-50';
            } else if (isFocused) {
              cardClass = 'border-indigo-400 bg-indigo-500/15 text-white ring-1 ring-indigo-400/40';
            }

            return (
              <Reorder.Item
                key={step.id}
                value={step}
                dragListener={!submitted}
                onClick={() => !submitted && setFocusedIdx(idx)}
                className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 transition-colors select-none ${
                  submitted ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                } ${cardClass}`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {!submitted && (
                    <GripVertical className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <span
                    className={`w-6 h-6 shrink-0 rounded-lg flex items-center justify-center text-xs font-mono font-bold border ${
                      isCorrectPos
                        ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                        : isWrongPos
                          ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                          : isFocused
                            ? 'bg-indigo-500 border-indigo-300 text-white'
                            : 'bg-slate-950/80 border-slate-700 text-slate-300'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-medium leading-snug">
                      {step.label}
                    </div>
                    {step.codeRef && (
                      <div className="text-[11px] font-code text-slate-400 truncate mt-0.5">
                        {step.codeRef}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {submitted ? (
                    isCorrectPos ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300">
                        <Check className="w-4 h-4" /> Step #{idx + 1}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-300">
                        <X className="w-4 h-4" /> Expected #{expectedIdx + 1}
                      </span>
                    )
                  ) : (
                    <>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.9 }}
                        disabled={idx === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveStep(idx, idx - 1);
                        }}
                        className="p-1.5 rounded-lg border border-slate-700/80 bg-slate-950/70 hover:bg-slate-800 disabled:opacity-30 text-slate-300 transition-colors cursor-pointer disabled:cursor-not-allowed"
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </motion.button>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.9 }}
                        disabled={idx === orderedSteps.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          moveStep(idx, idx + 1);
                        }}
                        className="p-1.5 rounded-lg border border-slate-700/80 bg-slate-950/70 hover:bg-slate-800 disabled:opacity-30 text-slate-300 transition-colors cursor-pointer disabled:cursor-not-allowed"
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </motion.button>
                    </>
                  )}
                </div>
              </Reorder.Item>
            );
          })}
        </Reorder.Group>
      </div>

      {!submitted && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleConfirm}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 text-white transition-all cursor-pointer"
          >
            Verify Order
            <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-black/25 font-mono">Enter</kbd>
          </button>
        </div>
      )}
    </div>
  );
};
