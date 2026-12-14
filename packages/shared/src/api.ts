import { z } from 'zod';
import { AgentSourceSchema } from './events.js';
import { MicroDrillSchema } from './drills.js';

export const WaitStateKindSchema = z.enum([
  'IDLE',
  'AGENT_WORKING',
  'DRILL_READY',
  'DRILLING',
  'AGENT_COMPLETED_HOLD',
]);
export type WaitStateKind = z.infer<typeof WaitStateKindSchema>;

export const SessionWaitStateSchema = z.object({
  sessionId: z.string().min(1),
  workspacePath: z.string(),
  source: AgentSourceSchema,
  state: WaitStateKindSchema,
  activeToolName: z.string().optional(),
  turnStartedAtMs: z.number().int().nonnegative().optional(),
  lastEventAtMs: z.number().int().nonnegative(),
  pendingDrillId: z.string().optional(),
  completedDuringDrill: z.boolean().default(false),
  mutatedFiles: z.array(z.string()).default([]),
});
export type SessionWaitState = z.infer<typeof SessionWaitStateSchema>;

export const DrillResultSubmissionSchema = z.object({
  drillId: z.string().min(1),
  sessionId: z.string().optional(),
  workspacePath: z.string(),
  correct: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  selectedAnswer: z.unknown(),
  skipped: z.boolean().default(false),
  answeredAtMs: z.number().int().nonnegative().optional(),
});
export type DrillResultSubmission = z.infer<typeof DrillResultSubmissionSchema>;

export const ComprehensionDebtItemSchema = z.object({
  filePath: z.string(),
  conceptTag: z.string(),
  riskScore: z.number().min(0).max(100),
  unreviewedCommitsOrTurns: z.number().int().nonnegative(),
  masteryScore: z.number().min(0).max(1),
  lastMutatedAtMs: z.number().int().nonnegative(),
});
export type ComprehensionDebtItem = z.infer<typeof ComprehensionDebtItemSchema>;

export const ComprehensionDebtSummarySchema = z.object({
  workspacePath: z.string(),
  totalDrillsCompleted: z.number().int().nonnegative(),
  correctCount: z.number().int().nonnegative(),
  accuracyRate: z.number().min(0).max(1),
  currentStreak: z.number().int().nonnegative(),
  pendingDrillCount: z.number().int().nonnegative(),
  highRiskUnreviewedCount: z.number().int().nonnegative(),
  overallDebtScore: z.number().min(0).max(100),
  items: z.array(ComprehensionDebtItemSchema),
});
export type ComprehensionDebtSummary = z.infer<typeof ComprehensionDebtSummarySchema>;

export const WsShowDrillMessageSchema = z.object({
  type: z.literal('SHOW_DRILL'),
  sessionId: z.string(),
  drill: MicroDrillSchema,
  queueDepth: z.number().int().nonnegative(),
});
export type WsShowDrillMessage = z.infer<typeof WsShowDrillMessageSchema>;

export const WsAgentCompletedMessageSchema = z.object({
  type: z.literal('AGENT_COMPLETED'),
  sessionId: z.string(),
  workspacePath: z.string(),
  timestampMs: z.number().int().nonnegative(),
  terminationReason: z.string().optional(),
});
export type WsAgentCompletedMessage = z.infer<typeof WsAgentCompletedMessageSchema>;

export const WsStateUpdateMessageSchema = z.object({
  type: z.literal('STATE_UPDATE'),
  session: SessionWaitStateSchema,
  debtSummary: ComprehensionDebtSummarySchema.optional(),
});
export type WsStateUpdateMessage = z.infer<typeof WsStateUpdateMessageSchema>;

export const WsDrillRecordedMessageSchema = z.object({
  type: z.literal('DRILL_RECORDED'),
  drillId: z.string(),
  correct: z.boolean(),
  streak: z.number().int().nonnegative(),
  debtSummary: ComprehensionDebtSummarySchema,
});
export type WsDrillRecordedMessage = z.infer<typeof WsDrillRecordedMessageSchema>;

export const WsServerMessageSchema = z.discriminatedUnion('type', [
  WsShowDrillMessageSchema,
  WsAgentCompletedMessageSchema,
  WsStateUpdateMessageSchema,
  WsDrillRecordedMessageSchema,
]);
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;

export const DiffChangeKindSchema = z.enum(['added', 'updated', 'deleted']);
export type DiffChangeKind = z.infer<typeof DiffChangeKindSchema>;

export const DiffDiagramLayerSchema = z.enum(['ui', 'api', 'core', 'data', 'test']);
export type DiffDiagramLayer = z.infer<typeof DiffDiagramLayerSchema>;

export const DiffDiagramNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  filePath: z.string(),
  changeKind: DiffChangeKindSchema,
  linesAdded: z.number().int().nonnegative(),
  linesDeleted: z.number().int().nonnegative(),
  summary: z.string(),
  riskScore: z.number().min(0).max(100).optional(),
  drilled: z.boolean().optional(),
  layer: DiffDiagramLayerSchema.optional(),
});
export type DiffDiagramNode = z.infer<typeof DiffDiagramNodeSchema>;

export const DiffDiagramEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().optional(),
  impacted: z.boolean().optional(),
});
export type DiffDiagramEdge = z.infer<typeof DiffDiagramEdgeSchema>;

export const DiffSummaryTotalsSchema = z.object({
  added: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  filesChanged: z.number().int().nonnegative(),
});
export type DiffSummaryTotals = z.infer<typeof DiffSummaryTotalsSchema>;

export const DiffSummaryDiagramSchema = z.object({
  workspacePath: z.string(),
  generatedAtMs: z.number().int().nonnegative(),
  totals: DiffSummaryTotalsSchema,
  nodes: z.array(DiffDiagramNodeSchema),
  edges: z.array(DiffDiagramEdgeSchema),
});
export type DiffSummaryDiagram = z.infer<typeof DiffSummaryDiagramSchema>;
