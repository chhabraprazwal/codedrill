import React from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, XCircle, ArrowRight, ExternalLink } from 'lucide-react';

interface FeedbackBannerProps {
  correct: boolean;
  explanation: string;
  filePath: string;
  line: number;
  onNext: () => void;
  onOpenFile?: (filePath: string) => void;
}

export const FeedbackBanner: React.FC<FeedbackBannerProps> = ({
  correct,
  explanation,
  filePath,
  line,
  onNext,
  onOpenFile,
}) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      className={`rounded-xl border p-4 ${
        correct
          ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-50'
          : 'bg-rose-950/50 border-rose-500/40 text-rose-50'
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          {correct ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm">
                {correct ? 'Sharp eye — model verified!' : 'Not quite — mental model updated'}
              </span>
              <button
                type="button"
                onClick={() => onOpenFile?.(filePath)}
                className="inline-flex items-center gap-1 text-[11px] font-code px-2 py-0.5 rounded bg-black/25 hover:bg-black/40 text-slate-200 transition-colors cursor-pointer"
              >
                {filePath}:{line}
                <ExternalLink className="w-3 h-3 opacity-70" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-200/90 max-w-2xl">
              {explanation}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onNext}
          className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
            correct
              ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
              : 'bg-slate-100 hover:bg-white text-slate-950'
          }`}
        >
          Next Drill
          <ArrowRight className="w-3.5 h-3.5" />
          <kbd className="ml-1 px-1.5 py-0.5 text-[10px] rounded bg-black/15 font-mono">Space</kbd>
        </button>
      </div>
    </motion.div>
  );
};
