import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Loader2, Cpu } from 'lucide-react';
import type { SessionWaitState } from '@codedrill/shared';

interface WarmupPillProps {
  session: SessionWaitState;
}

export const WarmupPill: React.FC<WarmupPillProps> = ({ session }) => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const start = session.turnStartedAtMs ?? session.lastEventAtMs ?? Date.now();
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [session.turnStartedAtMs, session.lastEventAtMs]);

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full border border-indigo-400/30 bg-indigo-950/60 text-indigo-200 text-xs"
    >
      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
      <span className="font-medium">MICRO_WAIT</span>
      <span className="text-indigo-300/70">•</span>
      <span className="inline-flex items-center gap-1 text-indigo-200/90">
        <Cpu className="w-3 h-3" />
        {session.activeToolName ?? 'Agent thinking'}
      </span>
      <span className="font-code text-indigo-300 tabular-nums">{elapsedSec}s</span>
    </motion.div>
  );
};
