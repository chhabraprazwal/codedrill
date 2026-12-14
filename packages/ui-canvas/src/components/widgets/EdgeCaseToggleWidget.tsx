import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { SlidersHorizontal, CheckCircle2, AlertTriangle, Flame } from 'lucide-react';
import type { EdgeCaseToggleDrill } from '@codedrill/shared';
import { CodeBlock } from '../CodeBlock';

interface EdgeCaseToggleWidgetProps {
  drill: EdgeCaseToggleDrill;
  submitted: boolean;
  disabled?: boolean;
  onSubmit: (correct: boolean, selectedAnswer: unknown) => void;
  onOpenFile?: (filePath: string) => void;
}

type PredictedOutcome = 'pass' | 'fail' | 'throws';

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

const OUTCOME_LABELS: Record<PredictedOutcome, { label: string; badgeClass: string }> = {
  pass: {
    label: 'Passes Cleanly',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  },
  fail: {
    label: 'Silent Failure',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  },
  throws: {
    label: 'Throws Error',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  },
};

export const EdgeCaseToggleWidget: React.FC<EdgeCaseToggleWidgetProps> = ({
  drill,
  submitted,
  disabled,
  onSubmit,
  onOpenFile,
}) => {
  const [flaggedFailing, setFlaggedFailing] = useState<Set<string>>(new Set());

  useEffect(() => {
    setFlaggedFailing(new Set());
  }, [drill.id]);

  const toggleCase = (id: string) => {
    if (submitted) return;
    setFlaggedFailing((prev) => {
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
        if (idx < drill.cases.length) {
          e.preventDefault();
          toggleCase(drill.cases[idx].id);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const correctSet = new Set(drill.correctFailingCaseIds);
        onSubmit(setsEqual(flaggedFailing, correctSet), Array.from(flaggedFailing));
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [drill.cases, drill.correctFailingCaseIds, flaggedFailing, submitted, disabled, onSubmit]);

  const handleConfirm = () => {
    if (submitted) return;
    const correctSet = new Set(drill.correctFailingCaseIds);
    onSubmit(setsEqual(flaggedFailing, correctSet), Array.from(flaggedFailing));
  };

  const correctSet = new Set(drill.correctFailingCaseIds);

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
            <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-400" />
            Toggle each input pill: <strong className="text-slate-200">Passes Cleanly</strong> vs{' '}
            <strong className="text-rose-300">Breaks / Throws</strong>
          </span>
          <span className="tabular-nums">{flaggedFailing.size} flagged as breaking</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {drill.cases.map((item, idx) => {
            const isFlagged = flaggedFailing.has(item.id);
            const shouldFail = correctSet.has(item.id);
            const isRight = submitted && isFlagged === shouldFail;
            const isWrong = submitted && isFlagged !== shouldFail;
            const actualMeta = OUTCOME_LABELS[item.expectedOutcome];

            let cardClass = isFlagged
              ? 'border-rose-400/70 bg-rose-500/15 text-rose-50'
              : 'border-slate-700/70 bg-slate-900/70 hover:border-indigo-400/50 text-slate-200';
            if (isRight) {
              cardClass = 'border-emerald-400 bg-emerald-500/15 text-emerald-50';
            } else if (isWrong) {
              cardClass = 'border-rose-400 bg-rose-500/20 text-rose-50';
            }

            return (
              <motion.button
                key={item.id}
                type="button"
                whileTap={submitted ? undefined : { scale: 0.985 }}
                disabled={submitted}
                onClick={() => toggleCase(item.id)}
                className={`flex flex-col gap-2 rounded-xl border p-3.5 text-left transition-all cursor-pointer disabled:cursor-default ${cardClass}`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <div className="flex items-center gap-2 min-w-0">
                    <kbd className="w-5 h-5 shrink-0 rounded flex items-center justify-center text-[11px] font-mono font-semibold bg-slate-950/70 text-slate-400 border border-slate-700">
                      {idx + 1}
                    </kbd>
                    <span className="text-xs font-semibold truncate">{item.label}</span>
                  </div>

                  {!submitted ? (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        isFlagged
                          ? 'bg-rose-500/25 text-rose-200 border-rose-400/40'
                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      }`}
                    >
                      {isFlagged ? (
                        <>
                          <Flame className="w-3 h-3" /> Breaks / Throws
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-3 h-3" /> Passes Cleanly
                        </>
                      )}
                    </span>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${actualMeta.badgeClass}`}
                    >
                      {item.expectedOutcome === 'pass' ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : (
                        <AlertTriangle className="w-3 h-3" />
                      )}
                      {actualMeta.label}
                    </span>
                  )}
                </div>

                <div className="font-code text-xs px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800 text-indigo-200 truncate">
                  {item.inputSummary}
                </div>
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
            Test Edge Cases
            <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-black/25 font-mono">Enter</kbd>
          </button>
        </div>
      )}
    </div>
  );
};
