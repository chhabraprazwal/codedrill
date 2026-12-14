import { z } from 'zod';

export const EstimatedSecondsSchema = z.union([
  z.literal(30),
  z.literal(60),
  z.literal(90),
]);
export type EstimatedSeconds = z.infer<typeof EstimatedSecondsSchema>;

export const CodeSnippetSchema = z.object({
  language: z.string(),
  startLine: z.number().int().min(1),
  lines: z.array(z.string()),
  highlightedLines: z.array(z.number().int().min(1)).optional(),
});
export type CodeSnippet = z.infer<typeof CodeSnippetSchema>;

export const DrillBaseSchema = z.object({
  id: z.string().min(1),
  workspacePath: z.string(),
  filePath: z.string(),
  symbolName: z.string().optional(),
  commitOrTurnRef: z.string(),
  riskScore: z.number().min(0).max(100),
  estimatedSeconds: EstimatedSecondsSchema,
  conceptTag: z.string(),
  title: z.string(),
  codeSnippet: CodeSnippetSchema,
  explanation: z.string(),
});
export type DrillBase = z.infer<typeof DrillBaseSchema>;

export const ExecutionTracerDrillSchema = DrillBaseSchema.extend({
  type: z.literal('execution_tracer'),
  prompt: z.string(),
  inputDescription: z.string(),
  options: z.array(z.string()).min(2),
  correctOptionIndex: z.number().int().min(0),
});
export type ExecutionTracerDrill = z.infer<typeof ExecutionTracerDrillSchema>;

export const InvariantHunterDrillSchema = DrillBaseSchema.extend({
  type: z.literal('invariant_hunter'),
  prompt: z.string(),
  selectableLines: z.array(z.number().int().min(1)).min(1),
  allowNoDefectOption: z.boolean(),
  correctLine: z.union([z.number().int().min(1), z.literal('NO_DEFECT')]),
});
export type InvariantHunterDrill = z.infer<typeof InvariantHunterDrillSchema>;

export const BlastRadiusCandidateSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  filePath: z.string().optional(),
});
export type BlastRadiusCandidate = z.infer<typeof BlastRadiusCandidateSchema>;

export const BlastRadiusDrillSchema = DrillBaseSchema.extend({
  type: z.literal('blast_radius_picker'),
  prompt: z.string(),
  changedSymbol: z.string(),
  candidateCallers: z.array(BlastRadiusCandidateSchema).min(2),
  correctCallerIds: z.array(z.string()),
});
export type BlastRadiusDrill = z.infer<typeof BlastRadiusDrillSchema>;

export const DiffIntentMatchDrillSchema = DrillBaseSchema.extend({
  type: z.literal('diff_intent_match'),
  prompt: z.string(),
  diffHunk: z.string(),
  options: z.array(z.string()).min(2),
  correctOptionIndex: z.number().int().min(0),
});
export type DiffIntentMatchDrill = z.infer<typeof DiffIntentMatchDrillSchema>;

export const EdgeCaseItemSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  inputSummary: z.string(),
  expectedOutcome: z.enum(['pass', 'fail', 'throws']),
});
export type EdgeCaseItem = z.infer<typeof EdgeCaseItemSchema>;

export const EdgeCaseToggleDrillSchema = DrillBaseSchema.extend({
  type: z.literal('edge_case_toggle'),
  prompt: z.string(),
  cases: z.array(EdgeCaseItemSchema).min(2),
  correctFailingCaseIds: z.array(z.string()),
});
export type EdgeCaseToggleDrill = z.infer<typeof EdgeCaseToggleDrillSchema>;

export const ExecutionOrderStepSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  codeRef: z.string().optional(),
});
export type ExecutionOrderStep = z.infer<typeof ExecutionOrderStepSchema>;

export const ExecutionOrderDrillSchema = DrillBaseSchema.extend({
  type: z.literal('execution_order'),
  prompt: z.string(),
  steps: z.array(ExecutionOrderStepSchema).min(3).max(6),
  correctOrder: z.array(z.string().min(1)).min(3).max(6),
});
export type ExecutionOrderDrill = z.infer<typeof ExecutionOrderDrillSchema>;

export const DrillTypeSchema = z.enum([
  'execution_tracer',
  'invariant_hunter',
  'blast_radius_picker',
  'diff_intent_match',
  'edge_case_toggle',
  'execution_order',
]);
export type DrillType = z.infer<typeof DrillTypeSchema>;

export const MicroDrillSchema = z.discriminatedUnion('type', [
  ExecutionTracerDrillSchema,
  InvariantHunterDrillSchema,
  BlastRadiusDrillSchema,
  DiffIntentMatchDrillSchema,
  EdgeCaseToggleDrillSchema,
  ExecutionOrderDrillSchema,
]);
export type MicroDrill = z.infer<typeof MicroDrillSchema>;
