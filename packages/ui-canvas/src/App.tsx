import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Zap,
  Flame,
  BarChart3,
  Clock,
  ShieldAlert,
  Radio,
  Sparkles,
  Keyboard,
  GitBranch,
} from 'lucide-react';
import type { DrillType, MicroDrill } from '@codedrill/shared';
import { useDaemonConnection } from './lib/useDaemonConnection';
import { ExecutionTracerWidget } from './components/widgets/ExecutionTracerWidget';
import { InvariantHunterWidget } from './components/widgets/InvariantHunterWidget';
import { BlastRadiusWidget } from './components/widgets/BlastRadiusWidget';
import { DiffIntentMatchWidget } from './components/widgets/DiffIntentMatchWidget';
import { EdgeCaseToggleWidget } from './components/widgets/EdgeCaseToggleWidget';
import { ExecutionOrderWidget } from './components/widgets/ExecutionOrderWidget';
import { FeedbackBanner } from './components/FeedbackBanner';
import { DebtMapDrawer } from './components/DebtMapDrawer';
import { InterruptBanner } from './components/InterruptBanner';
import { WarmupPill } from './components/WarmupPill';
import { OutroSummary } from './components/OutroSummary';
import { DEMO_DRILLS } from './demoDrills';

const DRILL_TYPE_META: Record<DrillType, { label: string; short: string }> = {
  execution_tracer: { label: 'Execution Tracer', short: 'Trace' },
  invariant_hunter: { label: 'Invariant Hunter', short: 'Invariant' },
  blast_radius_picker: { label: 'Blast Radius', short: 'Blast Radius' },
  diff_intent_match: { label: 'Diff Intent Match', short: 'Diff Intent' },
  edge_case_toggle: { label: 'Edge Case Toggle', short: 'Edge Cases' },
  execution_order: { label: 'Execution Order', short: 'Order' },
};

export const App: React.FC = () => {
  const conn = useDaemonConnection();
  const [debtOpen, setDebtOpen] = useState(false);
  const [submission, setSubmission] = useState<{
    drillId: string;
    correct: boolean;
  } | null>(null);
  const drillStartedAtRef = useRef<number>(Date.now());

  const drill: MicroDrill | null = conn.activeDrill;
  const isSubmitted = Boolean(drill && submission && submission.drillId === drill.id);

  useEffect(() => {
    drillStartedAtRef.current = Date.now();
    setSubmission(null);
  }, [drill?.id]);

  const handleSubmit = useCallback(
    (correct: boolean, selectedAnswer: unknown) => {
      if (!drill) return;
      const durationMs = Math.max(0, Date.now() - drillStartedAtRef.current);
      setSubmission({ drillId: drill.id, correct });
      void conn.submitResult({
        drillId: drill.id,
        sessionId: conn.sessionState?.sessionId,
        workspacePath: drill.workspacePath,
        correct,
        durationMs,
        selectedAnswer,
        skipped: false,
        answeredAtMs: Date.now(),
      });
    },
    [drill, conn],
  );

  const handleNext = useCallback(() => {
    setSubmission(null);
    conn.nextDrill();
  }, [conn]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        if (debtOpen) {
          e.preventDefault();
          setDebtOpen(false);
        } else if (conn.interrupt.active) {
          e.preventDefault();
          conn.dismissInterrupt();
        }
      } else if (e.key === ' ' && isSubmitted && !debtOpen && !conn.interrupt.active) {
        e.preventDefault();
        handleNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [debtOpen, isSubmitted, conn, handleNext]);

  const riskBadgeClass =
    (drill?.riskScore ?? 0) >= 80
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : (drill?.riskScore ?? 0) >= 60
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

  return (
    <div className="min-h-screen bg-[var(--cd-bg-primary)] text-[var(--cd-text-primary)] px-4 py-5 sm:px-6">
      <div className="max-w-4xl mx-auto space-y-4">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-md shadow-indigo-950/50">
              <Zap className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight text-slate-100">CodeDrill</h1>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    conn.mode === 'live'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}
                >
                  <Radio className="w-2.5 h-2.5" />
                  {conn.mode === 'live' ? 'LIVE DAEMON' : 'DEMO CANVAS'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Turn agent wait time into codebase mastery
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {conn.sessionState?.state === 'AGENT_WORKING' && (
              <WarmupPill session={conn.sessionState} />
            )}

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-xs font-semibold text-orange-300">
              <Flame className="w-3.5 h-3.5 text-orange-400" />
              <span className="tabular-nums">{conn.streak}</span>
            </div>

            <button
              type="button"
              onClick={() => {
                setDebtOpen((prev) => !prev);
                void conn.refreshDebt();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                debtOpen
                  ? 'bg-indigo-500/20 text-indigo-200 border-indigo-400/50'
                  : 'bg-slate-900/90 text-slate-200 border-slate-800 hover:border-slate-700'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5 text-indigo-400" />
              Debt Map
              {conn.debtSummary.highRiskUnreviewedCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-amber-500/20 text-amber-300">
                  {conn.debtSummary.highRiskUnreviewedCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Graceful Instant Interrupt Banner */}
        <InterruptBanner
          interrupt={conn.interrupt}
          onResume={conn.dismissInterrupt}
          onJumpToArtifacts={() => {
            if (drill) void conn.openFile(drill.filePath);
            conn.dismissInterrupt();
          }}
        />

        {/* Demo Mode Switcher */}
        {conn.mode !== 'live' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900/60 border border-slate-800/80 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {DEMO_DRILLS.map((d, idx) => {
                const active = !conn.caughtUp && conn.demoIndex === idx;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => conn.selectDemoDrill(idx)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-indigo-500 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    {DRILL_TYPE_META[d.type].short}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={conn.showOutro}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  conn.caughtUp
                    ? 'bg-emerald-500 text-slate-950 font-semibold'
                    : 'text-emerald-300/80 hover:text-emerald-200 hover:bg-emerald-500/10'
                }`}
              >
                <GitBranch className="w-3 h-3" />
                Outro Diagram
              </button>
            </div>
            <button
              type="button"
              onClick={conn.simulateInterrupt}
              className="inline-flex items-center gap-1 text-[11px] text-emerald-300/90 hover:text-emerald-200 px-2 py-1 rounded-lg hover:bg-emerald-500/10 transition-colors cursor-pointer"
              title="Preview Graceful Instant Interrupt"
            >
              <Sparkles className="w-3 h-3" />
              Test Interrupt
            </button>
          </div>
        )}

        {/* Private Comprehension Debt Map Drawer */}
        <DebtMapDrawer
          open={debtOpen}
          summary={conn.debtSummary}
          onClose={() => setDebtOpen(false)}
          onRefresh={() => void conn.refreshDebt()}
          onOpenFile={(p) => void conn.openFile(p)}
        />

        {/* All Caught Up Outro Screen + Diff Architecture Diagram */}
        {!debtOpen && (conn.caughtUp || !drill) && (
          <OutroSummary
            debtSummary={conn.debtSummary}
            streak={conn.streak}
            diffDiagram={conn.diffDiagram}
            onReplayDemoPack={() => void conn.replayDemoPack()}
            onOpenDebtMap={() => {
              setDebtOpen(true);
              void conn.refreshDebt();
            }}
            onOpenFile={(p) => void conn.openFile(p)}
          />
        )}

        {/* Active Drill Card */}
        {drill && !conn.caughtUp && !debtOpen && (
          <AnimatePresence mode="wait">
            <motion.main
              key={drill.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: conn.interrupt.active ? 0.42 : 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className={`rounded-2xl border border-slate-800/90 bg-slate-900/75 backdrop-blur-sm p-5 space-y-4 shadow-xl transition-opacity ${
                conn.interrupt.active ? 'pointer-events-none select-none' : ''
              }`}
            >
              {/* Drill Metadata Row */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                    {DRILL_TYPE_META[drill.type].label}
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-code bg-slate-800/90 text-slate-300">
                    #{drill.conceptTag}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${riskBadgeClass}`}
                  >
                    <ShieldAlert className="w-3 h-3" />
                    Risk {Math.round(drill.riskScore)}
                  </span>
                </div>

                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />~{drill.estimatedSeconds}s
                  </span>
                </div>
              </div>

              {/* Drill Title & Prompt */}
              <div className="space-y-1">
                <h2 className="text-base sm:text-lg font-bold text-slate-50 tracking-tight">
                  {drill.title}
                </h2>
                <p className="text-sm text-slate-300">{drill.prompt}</p>
              </div>

              {/* Interactive Widget */}
              {drill.type === 'execution_tracer' && (
                <ExecutionTracerWidget
                  drill={drill}
                  submitted={isSubmitted}
                  disabled={debtOpen || conn.interrupt.active}
                  onSubmit={handleSubmit}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}
              {drill.type === 'invariant_hunter' && (
                <InvariantHunterWidget
                  drill={drill}
                  submitted={isSubmitted}
                  disabled={debtOpen || conn.interrupt.active}
                  onSubmit={handleSubmit}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}
              {drill.type === 'blast_radius_picker' && (
                <BlastRadiusWidget
                  drill={drill}
                  submitted={isSubmitted}
                  disabled={debtOpen || conn.interrupt.active}
                  onSubmit={handleSubmit}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}
              {drill.type === 'diff_intent_match' && (
                <DiffIntentMatchWidget
                  drill={drill}
                  submitted={isSubmitted}
                  disabled={debtOpen || conn.interrupt.active}
                  onSubmit={handleSubmit}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}
              {drill.type === 'edge_case_toggle' && (
                <EdgeCaseToggleWidget
                  drill={drill}
                  submitted={isSubmitted}
                  disabled={debtOpen || conn.interrupt.active}
                  onSubmit={handleSubmit}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}
              {drill.type === 'execution_order' && (
                <ExecutionOrderWidget
                  drill={drill}
                  submitted={isSubmitted}
                  disabled={debtOpen || conn.interrupt.active}
                  onSubmit={handleSubmit}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}

              {/* Immediate Visual Feedback + Concise Why */}
              {isSubmitted && submission && (
                <FeedbackBanner
                  correct={submission.correct}
                  explanation={drill.explanation}
                  filePath={drill.filePath}
                  line={drill.codeSnippet.startLine}
                  onNext={handleNext}
                  onOpenFile={(p) => void conn.openFile(p)}
                />
              )}
            </motion.main>
          </AnimatePresence>
        )}

        {/* Footer Keyboard Hints */}
        <footer className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Keyboard className="w-3.5 h-3.5" />
              <kbd className="px-1 rounded bg-slate-900 border border-slate-800 text-slate-400">1-6</kbd> Select
            </span>
            <span>
              <kbd className="px-1 rounded bg-slate-900 border border-slate-800 text-slate-400">↑↓</kbd> Reorder
            </span>
            <span>
              <kbd className="px-1 rounded bg-slate-900 border border-slate-800 text-slate-400">Enter</kbd> Submit
            </span>
            <span>
              <kbd className="px-1 rounded bg-slate-900 border border-slate-800 text-slate-400">Space</kbd> Next
            </span>
            <span>
              <kbd className="px-1 rounded bg-slate-900 border border-slate-800 text-slate-400">Esc</kbd> Dismiss
            </span>
          </div>
          <span className="font-code text-slate-600">ws://127.0.0.1:48210/ws</span>
        </footer>
      </div>
    </div>
  );
};
