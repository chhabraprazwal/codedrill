export interface HookFixture {
  name: string;
  event:
    | 'SessionStart'
    | 'PreInvocation'
    | 'PreToolUse'
    | 'PostToolUse'
    | 'PostInvocation'
    | 'Stop';
  stdin: string;
  expectedStdout: Record<string, unknown>;
}

const WORKSPACE = 'c:/Users/prazw/explorations/codedrill';
const SESSION_ID = 'sess-fixture-001';
const ROOT_SESSION_ID = 'root-sess-fixture-001';

export const ANTIGRAVITY_HOOK_FIXTURES: Record<string, HookFixture> = {
  sessionStart: {
    name: 'SessionStart',
    event: 'SessionStart',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      artifactDir: 'C:/Users/prazw/.gemini/antigravity/brain/sess-fixture-001',
      timestampMs: 1734150000000,
    }),
    expectedStdout: {},
  },

  preInvocation: {
    name: 'PreInvocation',
    event: 'PreInvocation',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      lastUserInput: 'Refactor the payment retry queue to prevent duplicate charges',
      stepIdx: 1,
      timestampMs: 1734150001000,
    }),
    expectedStdout: {},
  },

  preToolUseRunCommand: {
    name: 'PreToolUse (run_command)',
    event: 'PreToolUse',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      toolCallId: 'tc-001',
      toolName: 'run_command',
      toolInput: {
        CommandLine: 'npm test',
      },
      command: 'npm test',
      timestampMs: 1734150002000,
    }),
    expectedStdout: { decision: 'allow' },
  },

  preToolUseInvokeSubagent: {
    name: 'PreToolUse (invoke_subagent)',
    event: 'PreToolUse',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      toolCallId: 'tc-002',
      toolName: 'invoke_subagent',
      toolInput: {
        description: 'Audit auth middleware',
      },
      timestampMs: 1734150003000,
    }),
    expectedStdout: { decision: 'allow' },
  },

  postToolUseWriteFile: {
    name: 'PostToolUse (write_file)',
    event: 'PostToolUse',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      toolCallId: 'tc-003',
      toolName: 'write_file',
      filePath: 'src/payments/retryQueue.ts',
      toolInput: {
        Path: `${WORKSPACE}/src/payments/retryQueue.ts`,
      },
      timestampMs: 1734150004000,
    }),
    expectedStdout: {},
  },

  postToolUseEditFile: {
    name: 'PostToolUse (edit_file)',
    event: 'PostToolUse',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      toolCallId: 'tc-004',
      toolName: 'edit_file',
      filePath: 'src/auth/jwtMiddleware.ts',
      toolInput: {
        Path: `${WORKSPACE}/src/auth/jwtMiddleware.ts`,
      },
      timestampMs: 1734150005000,
    }),
    expectedStdout: {},
  },

  postToolUseRunCommand: {
    name: 'PostToolUse (run_command)',
    event: 'PostToolUse',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      toolCallId: 'tc-001',
      toolName: 'run_command',
      command: 'npm test',
      exitCode: 0,
      timestampMs: 1734150012000,
    }),
    expectedStdout: {},
  },

  postToolUseInvokeSubagent: {
    name: 'PostToolUse (invoke_subagent)',
    event: 'PostToolUse',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      toolCallId: 'tc-002',
      toolName: 'invoke_subagent',
      timestampMs: 1734150018000,
    }),
    expectedStdout: {},
  },

  postInvocation: {
    name: 'PostInvocation',
    event: 'PostInvocation',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      stepIdx: 1,
      timestampMs: 1734150020000,
    }),
    expectedStdout: {},
  },

  stopFullyIdleFalse: {
    name: 'Stop (fullyIdle: false)',
    event: 'Stop',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      fullyIdle: false,
      terminationReason: 'subagent_running',
      timestampMs: 1734150025000,
    }),
    expectedStdout: {},
  },

  stopFullyIdleTrue: {
    name: 'Stop (fullyIdle: true)',
    event: 'Stop',
    stdin: JSON.stringify({
      sessionId: SESSION_ID,
      rootSessionId: ROOT_SESSION_ID,
      workspacePath: WORKSPACE,
      fullyIdle: true,
      terminationReason: 'completed',
      timestampMs: 1734150030000,
    }),
    expectedStdout: {},
  },
};

export const MALFORMED_STDIN_CASES: Array<{ name: string; stdin: string }> = [
  { name: 'empty string', stdin: '' },
  { name: 'whitespace only', stdin: '   \n\t  ' },
  { name: 'truncated JSON', stdin: '{"sessionId": "abc", "workspacePath":' },
  { name: 'plain non-JSON text', stdin: 'not-valid-json-at-all' },
  { name: 'JSON array instead of object', stdin: '[1, 2, 3]' },
  { name: 'JSON null', stdin: 'null' },
];
