export { computeNextSm2State } from './sm2.js';
export type { Sm2State } from './sm2.js';

export {
  DaemonStore,
  getDefaultDbPath,
  normalizeWorkspacePath,
} from './store.js';
export type {
  DrillAttemptRecord,
  DrillStatus,
  RecordAttemptInput,
  RecordAttemptResult,
  StoredDrillRow,
  WaitMetricRow,
} from './store.js';

export {
  SessionWaitStateMachine,
  getDefaultWarmupMs,
  isImmediateDrillTool,
  isSlowCommand,
} from './state-machine.js';
export type { StateMachineOptions } from './state-machine.js';

export {
  PreWarmQueue,
  createDefaultDrillPipeline,
  getDefaultDebounceMs,
} from './prewarm-queue.js';
export type { DrillPipeline, PreWarmJob, PreWarmQueueOptions } from './prewarm-queue.js';

export {
  createDaemonServer,
  createDemoDrill,
  createDemoDrillPack,
  getDefaultPort,
  getDefaultUiDistDir,
} from './server.js';
export type { DaemonServer, DaemonServerOptions } from './server.js';

export {
  buildDemoDiffSummary,
  buildDiffSummaryDiagram,
  inferLayer,
} from './diff-summary.js';
export type { BuildDiffSummaryOptions } from './diff-summary.js';
