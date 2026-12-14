import { z } from 'zod';

export const AgentSourceSchema = z.enum([
  'antigravity',
  'claude-code',
  'codex',
  'grok-build',
  'ci',
]);
export type AgentSource = z.infer<typeof AgentSourceSchema>;

export const NormalizedEventTypeSchema = z.enum([
  'SESSION_START',
  'TURN_START',
  'TOOL_START',
  'FILE_MUTATED',
  'TOOL_END',
  'TURN_STEP_END',
  'PERMISSION_WAIT',
  'AGENT_STOP',
]);
export type NormalizedEventType = z.infer<typeof NormalizedEventTypeSchema>;

export const NormalizedEventMetadataSchema = z.object({
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  filePath: z.string().optional(),
  command: z.string().optional(),
  stepIdx: z.number().int().optional(),
  fullyIdle: z.boolean().optional(),
  terminationReason: z.string().optional(),
  lastUserInput: z.string().optional(),
});
export type NormalizedEventMetadata = z.infer<typeof NormalizedEventMetadataSchema>;

export const NormalizedAgentEventSchema = z.object({
  eventId: z.string().min(1),
  timestampMs: z.number().int().nonnegative(),
  source: AgentSourceSchema,
  sessionId: z.string().min(1),
  rootSessionId: z.string().optional(),
  workspacePath: z.string(),
  artifactDir: z.string().optional(),
  type: NormalizedEventTypeSchema,
  metadata: NormalizedEventMetadataSchema.default({}),
});
export type NormalizedAgentEvent = z.infer<typeof NormalizedAgentEventSchema>;
