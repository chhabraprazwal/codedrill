import React, { useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldAlert, Flame, CheckCircle2, FolderGit2, X, RefreshCw } from 'lucide-react';
import type { ComprehensionDebtSummary, ComprehensionDebtItem } from '@codedrill/shared';

interface DebtMapDrawerProps {
  open: boolean;
  summary: ComprehensionDebtSummary;
  onClose: () => void;
  onRefresh: () => void;
  onOpenFile?: (filePath: string) => void;
}

interface DirectoryGroup {
  dir: string;
  avgMastery: number;
  unreviewedCount: number;
  maxRisk: number;
  items: ComprehensionDebtItem[];
}

function getDirectory(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : '.';
}

export const DebtMapDrawer: React.FC<DebtMapDrawerProps> = ({
  open,
  summary,
  onClose,
  onRefresh,
  onOpenFile,
}) => {
  const groups = useMemo<DirectoryGroup[]>(() => {
    const map = new Map<string, ComprehensionDebtItem[]>();
    for (const item of summary.items) {
      const dir = getDirectory(item.filePath);
      const list = map.get(dir) ?? [];
      list.push(item);
      map.set(dir, list);
    }

    return Array.from(map.entries())
      .map(([dir, items]) => {
        const avgMastery =
          items.reduce((acc, it) => acc + it.masteryScore, 0) / Math.max(1, items.length);
        const unreviewedCount = items.reduce((acc, it) => acc + it.unreviewedCommitsOrTurns, 0);
        const maxRisk = items.reduce((acc, it) => Math.max(acc, it.riskScore), 0);
        return { dir, avgMastery, unreviewedCount, maxRisk, items };
      })
      .sort((a, b) => b.maxRisk - a.maxRisk);
  }, [summary.items]);

  const accuracyPct = Math.round(summary.accuracyRate * 100);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.2 }}
          className="rounded-2xl border border-slate-700/70 bg-slate-900/95 backdrop-blur-md p-5 space-y-5 shadow-2xl"
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-3.5">
            <div className="flex items-center gap-2.5">
              <FolderGit2 className="w-5 h-5 text-indigo-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Private Comprehension Debt Map
                </h2>
                <p className="text-xs text-slate-400 font-code">{summary.workspacePath}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onRefresh}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer"
                title="Refresh debt map"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer"
                title="Close (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
              <div className="text-[11px] text-slate-400">Overall Mastery</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-xl font-bold text-emerald-400 tabular-nums">
                  {accuracyPct}%
                </span>
                <span className="text-[11px] text-slate-500">
                  ({summary.correctCount}/{summary.totalDrillsCompleted})
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
              <div className="text-[11px] text-slate-400">Debt Score</div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span
                  className={`text-xl font-bold tabular-nums ${
                    summary.overallDebtScore >= 60
                      ? 'text-rose-400'
                      : summary.overallDebtScore >= 30
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                  }`}
                >
                  {Math.round(summary.overallDebtScore)}
                </span>
                <span className="text-[11px] text-slate-500">/ 100</span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
              <div className="text-[11px] text-slate-400">High-Risk Unreviewed</div>
              <div className="mt-1 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-400" />
                <span className="text-xl font-bold text-amber-300 tabular-nums">
                  {summary.highRiskUnreviewedCount}
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3">
              <div className="text-[11px] text-slate-400">Active Streak</div>
              <div className="mt-1 flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-orange-400" />
                <span className="text-xl font-bold text-orange-300 tabular-nums">
                  {summary.currentStreak}
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Mastery & Unreviewed Risk by Directory
            </h3>
            {groups.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
                <CheckCircle2 className="w-6 h-6 text-emerald-400 mx-auto mb-2" />
                Zero unreviewed comprehension debt in this workspace.
              </div>
            ) : (
              <div className="space-y-2.5">
                {groups.map((group) => {
                  const pct = Math.round(group.avgMastery * 100);
                  const barColor =
                    pct >= 80 ? 'bg-emerald-500' : pct >= 55 ? 'bg-amber-400' : 'bg-rose-500';
                  return (
                    <div
                      key={group.dir}
                      className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-code text-xs font-semibold text-slate-200">
                          {group.dir}/
                        </span>
                        <div className="flex items-center gap-2 text-[11px]">
                          {group.unreviewedCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/25">
                              {group.unreviewedCount} unreviewed
                            </span>
                          )}
                          <span className="text-slate-300 font-semibold tabular-nums">
                            {pct}% mastery
                          </span>
                        </div>
                      </div>

                      <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>

                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {group.items.map((item) => (
                          <button
                            key={item.filePath}
                            type="button"
                            onClick={() => onOpenFile?.(item.filePath)}
                            className="inline-flex items-center gap-1.5 text-[11px] font-code px-2 py-1 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700/60 text-slate-300 transition-colors cursor-pointer"
                          >
                            <span>{item.filePath.split('/').pop()}</span>
                            <span className="text-[10px] text-slate-500">•</span>
                            <span
                              className={
                                item.riskScore >= 80
                                  ? 'text-rose-400'
                                  : item.riskScore >= 60
                                    ? 'text-amber-300'
                                    : 'text-emerald-400'
                              }
                            >
                              R{Math.round(item.riskScore)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
