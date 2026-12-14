import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Sparkles, ArrowUpRight, Play } from 'lucide-react';
import type { InterruptState } from '../lib/useDaemonConnection';

interface InterruptBannerProps {
  interrupt: InterruptState;
  onResume: () => void;
  onJumpToArtifacts: () => void;
}

export const InterruptBanner: React.FC<InterruptBannerProps> = ({
  interrupt,
  onResume,
  onJumpToArtifacts,
}) => {
  return (
    <AnimatePresence>
      {interrupt.active && (
        <motion.div
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          transition={{ duration: 0.2 }}
          className="rounded-xl border border-emerald-400/40 bg-emerald-950/85 backdrop-blur-md px-4 py-3 shadow-lg shadow-emerald-950/40 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
              <Sparkles className="w-4 h-4" />
            </span>
            <div>
              <p className="text-sm font-semibold text-emerald-50">
                Agent Ready — Jump to Artifacts
              </p>
              <p className="text-xs text-emerald-200/75">
                Your partial drill progress is preserved. Review agent output or finish this drill anytime.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onResume}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-emerald-400/30 text-emerald-100 hover:bg-emerald-500/20 transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Resume Drill
            </button>
            <button
              type="button"
              onClick={onJumpToArtifacts}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-400 hover:bg-emerald-300 text-slate-950 transition-colors cursor-pointer"
            >
              Jump to Artifacts
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
