import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ShieldCheck, Crosshair } from 'lucide-react';
import type { InvariantHunterDrill } from '@codedrill/shared';
import { CodeBlock } from '../CodeBlock';

interface InvariantHunterWidgetProps {
  drill: InvariantHunterDrill;
  submitted: boolean;
  disabled?: boolean;
  onSubmit: (correct: boolean, selectedAnswer: unknown) => void;
  onOpenFile?: (filePath: string) => void;
}

export const InvariantHunterWidget: React.FC<InvariantHunterWidgetProps> = ({
  drill,
  submitted,
  disabled,
  onSubmit,
  onOpenFile,
}) => {
  const [choice, setChoice] = useState<number | 'NO_DEFECT' | null>(null);

  useEffect(() => {
    setChoice(null);
  }, [drill.id]);

  useEffect(() => {
    if (submitted || disabled) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key >= '1' && e.key <= '4') {
        const idx = Number(e.key) - 1;
        if (idx < drill.selectableLines.length) {
          e.preventDefault();
          setChoice(drill.selectableLines[idx]);
        }
      } else if ((e.key === '0' || e.key.toLowerCase() === 'n') && drill.allowNoDefectOption) {
        e.preventDefault();
        setChoice('NO_DEFECT');
      } else if (e.key === 'Enter' && choice !== null) {
        e.preventDefault();
        onSubmit(choice === drill.correctLine, choice);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [drill.selectableLines, drill.allowNoDefectOption, drill.correctLine, choice, submitted, disabled, onSubmit]);

  const handleConfirm = () => {
    if (choice === null || submitted) return;
    onSubmit(choice === drill.correctLine, choice);
  };

  const noDefectSelected = choice === 'NO_DEFECT';
  const noDefectCorrect = submitted && drill.correctLine === 'NO_DEFECT';
  const noDefectWrong = submitted && noDefectSelected && drill.correctLine !== 'NO_DEFECT';

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <Crosshair className="w-3.5 h-3.5 text-indigo-400" />
        <span>
          Click a highlighted line in the gutter (keys <kbd className="font-mono text-slate-200">1-{Math.min(4, drill.selectableLines.length)}</kbd>)
          {drill.allowNoDefectOption ? ' or select "Invariant Holds" below.' : '.'}
        </span>
      </div>

      <CodeBlock
        snippet={drill.codeSnippet}
        filePath={drill.filePath}
        symbolName={drill.symbolName}
        selectableLines={drill.selectableLines}
        selectedLine={typeof choice === 'number' ? choice : null}
        correctLine={drill.correctLine}
        submitted={submitted}
        onSelectLine={(line) => setChoice(line)}
        onOpenFile={onOpenFile}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        {drill.allowNoDefectOption ? (
          <motion.button
            type="button"
            whileTap={submitted ? undefined : { scale: 0.985 }}
            disabled={submitted}
            onClick={() => setChoice('NO_DEFECT')}
            className={`flex items-center gap-2.5 px-4 py-2.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer disabled:cursor-default ${
              noDefectCorrect
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                : noDefectWrong
                  ? 'border-rose-400 bg-rose-500/20 text-rose-100'
                  : noDefectSelected
                    ? 'border-indigo-400 bg-indigo-500/20 text-white ring-1 ring-indigo-400/50'
                    : 'border-slate-700/70 bg-slate-900/70 hover:border-emerald-400/50 text-slate-200'
            }`}
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Invariant Holds (No Defect)</span>
            <kbd className="ml-1 px-1.5 py-0.5 text-[10px] rounded bg-slate-950/70 border border-slate-700 font-mono text-slate-400">
              N
            </kbd>
          </motion.button>
        ) : (
          <div />
        )}

        {!submitted && (
          <button
            type="button"
            disabled={choice === null}
            onClick={handleConfirm}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white transition-all cursor-pointer disabled:cursor-not-allowed"
          >
            {choice === 'NO_DEFECT'
              ? 'Confirm No Defect'
              : typeof choice === 'number'
                ? `Flag Line ${choice}`
                : 'Select a Line'}
            <kbd className="px-1.5 py-0.5 text-[10px] rounded bg-black/25 font-mono">Enter</kbd>
          </button>
        )}
      </div>
    </div>
  );
};
