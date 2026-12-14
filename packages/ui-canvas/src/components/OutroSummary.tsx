import React from 'react';
import { motion } from 'framer-motion';
import {
  Trophy,
  Flame,
  CheckCircle2,
  RotateCcw,
  Radio,
  BarChart3,
} from 'lucide-react';
import type { ComprehensionDebtSummary, DiffSummaryDiagram } from '@codedrill/shared';
import { DiffDiagram } from './DiffDiagram';

interface OutroSummaryProps {
  debtSummary: ComprehensionDebtSummary;
  streak: number;
  diffDiagram: DiffSummaryDiagram;
  onReplayDemoPack: () => void;
  onOpenDebtMap: () => void;
  onOpenFile?: (filePath: string) => void;
}

export const OutroSummary: React.FC<OutroSummaryProps> = ({
  debtSummary,
  streak,
  diffDiagram,
  onReplayDemoPack,
  onOpenDebtMap,
  onOpenFile,
}) => {
  const accuracyPct = Math.round(debtSummary.accuracyRate * 100);

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="rounded-2xl border border-emerald-500/30 bg-slate-900/80 backdrop-blur-sm p-5 sm:p-6 space-y-6 shadow-xl"
    >
      {/* Celebratory Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shadow-lg shadow-emerald-950/60">
            <Trophy className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-50 tracking-tight">
              All Caught Up!
            </h2>
            <p className="text-xs text-slate-400">
              You have verified every pending change in this workspace. Here is your holistic diff map.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3 py-2 text-center min-w-[76px]">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Drills</div>
            <div className="text-base font-bold text-slate-100 tabular-nums flex items-center justify-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              {debtSummary.totalDrillsCompleted}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3 py-2 text-center min-w-[76px]">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Accuracy</div>
            <div className="text-base font-bold text-emerald-400 tabular-nums">
              {accuracyPct}%
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3 py-2 text-center min-w-[76px]">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Streak</div>
            <div className="text-base font-bold text-orange-300 tabular-nums flex items-center justify-center gap-1">
              <Flame className="w-3.5 h-3.5 text-orange-400" />
              {streak}
            </div>
          </div>
        </div>
      </div>

      {/* Color-Coded Diff Architecture Diagram */}
      <DiffDiagram diagram={diffDiagram} onOpenFile={onOpenFile} />

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
        <div className="inline-flex items-center gap-2 text-xs text-slate-400">
          <span className="relative flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-indigo-500" />
          </span>
          <Radio className="w-3.5 h-3.5 text-indigo-400" />
          <span>Waiting for Next Agent Turn — new drills appear automatically</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenDebtMap}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 transition-colors cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-indigo-400" />
            Debt Map
          </button>
          <button
            type="button"
            onClick={onReplayDemoPack}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-500 hover:bg-indigo-400 text-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Load Fresh Demo Pack
          </button>
        </div>
      </div>
    </motion.section>
  );
};
