import { randomUUID } from 'node:crypto';
import {
  AgentSourceSchema,
  NormalizedAgentEventSchema,
  type AgentSource,
  type NormalizedAgentEvent,
  type NormalizedEventType,
} from '@codedrill/shared';

export type AntigravityHookEvent =
  | 'SessionStart'
  | 'PreInvocation'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostInvocation'
  | 'Stop';

const FILE_MUTATION_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'delete_file',
  'patch_file',
  'apply_patch',
  'write',
  'edit',
  'multiedit',
  'notebookedit',
]);

/**
 * CRITICAL SAFETY CONTRACT:
 * - PreToolUse: ALWAYS {"decision":"allow"}
 * - Stop: ALWAYS {} (NEVER {"decision":"continue"})
 * - SessionStart, PreInvocation, PostToolUse, PostInvocation (and any unknown event): ALWAYS {} (never injectSteps)
 */
export function getSafeStdoutResponse(hookEvent: string): string {
  if (hookEvent === 'PreToolUse') {
    return '{"decision":"allow"}';
  }
  return '{}';
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function resolveEventType(
  hookEvent: string,
  toolName?: string,
  filePath?: string,
): NormalizedEventType | null {
  switch (hookEvent) {
    case 'SessionStart':
      return 'SESSION_START';
    case 'PreInvocation':
      return 'TURN_START';
    case 'PreToolUse':
      return 'TOOL_START';
    case 'PostToolUse': {
      if (toolName && FILE_MUTATION_TOOLS.has(toolName.toLowerCase()) && filePath) {
        return 'FILE_MUTATED';
      }
      return 'TOOL_END';
    }
    case 'PostInvocation':
      return 'TURN_STEP_END';
    case 'Stop':
      return 'AGENT_STOP';
    default:
      return null;
  }
}

export interface MapHookInput {
  agent: string;
  hookEvent: string;
  rawStdin: string;
  nowMs?: number;
  fallbackCwd?: string;
}

export function mapHookEventToNormalized(
  input: MapHookInput,
): NormalizedAgentEvent | null {
  const trimmed = input.rawStdin.trim();
  if (!trimmed) {
    return null;
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const payload = asRecord(parsedUnknown);
  if (!payload) {
    return null;
  }

  const toolInput =
    asRecord(payload.toolInput) ??
    asRecord(payload.toolArgs) ??
    asRecord(payload.arguments) ??
    asRecord(payload.input);

  const toolName =
    asString(payload.toolName) ??
    asString(payload.tool) ??
    asString(payload.name);

  const filePath =
    asString(payload.filePath) ??
    asString(payload.path) ??
    asString(toolInput?.filePath) ??
    asString(toolInput?.targetFile) ??
    asString(toolInput?.TargetFile) ??
    asString(toolInput?.Path) ??
    asString(toolInput?.path);

  const command =
    asString(payload.command) ??
    asString(payload.commandLine) ??
    asString(toolInput?.command) ??
    asString(toolInput?.CommandLine) ??
    asString(toolInput?.commandLine);

  const eventType = resolveEventType(input.hookEvent, toolName, filePath);
  if (!eventType) {
    return null;
  }

  const sourceResult = AgentSourceSchema.safeParse(input.agent);
  const source: AgentSource = sourceResult.success ? sourceResult.data : 'antigravity';

  const sessionId =
    asString(payload.sessionId) ??
    asString(payload.conversationId) ??
    asString(payload.session_id) ??
    'unknown-session';

  const rootSessionId =
    asString(payload.rootSessionId) ?? asString(payload.rootConversationId);

  const workspacePath =
    asString(payload.workspacePath) ??
    asString(payload.workspaceDir) ??
    asString(payload.cwd) ??
    input.fallbackCwd ??
    process.cwd();

  const artifactDir = asString(payload.artifactDir);
  const timestampMs =
    typeof payload.timestampMs === 'number' && Number.isFinite(payload.timestampMs) && payload.timestampMs >= 0
      ? Math.trunc(payload.timestampMs)
      : (input.nowMs ?? Date.now());

  const candidate: NormalizedAgentEvent = {
    eventId: asString(payload.eventId) ?? randomUUID(),
    timestampMs,
    source,
    sessionId,
    ...(rootSessionId ? { rootSessionId } : {}),
    workspacePath,
    ...(artifactDir ? { artifactDir } : {}),
    type: eventType,
    metadata: {
      ...(asString(payload.toolCallId) ? { toolCallId: asString(payload.toolCallId) } : {}),
      ...(toolName ? { toolName } : {}),
      ...(filePath ? { filePath } : {}),
      ...(command ? { command } : {}),
      ...(asInt(payload.stepIdx) !== undefined ? { stepIdx: asInt(payload.stepIdx) } : {}),
      ...(asBoolean(payload.fullyIdle) !== undefined ? { fullyIdle: asBoolean(payload.fullyIdle) } : {}),
      ...(asString(payload.terminationReason) ? { terminationReason: asString(payload.terminationReason) } : {}),
      ...(asString(payload.lastUserInput) ? { lastUserInput: asString(payload.lastUserInput) } : {}),
    },
  };

  const validated = NormalizedAgentEventSchema.safeParse(candidate);
  return validated.success ? validated.data : null;
}
