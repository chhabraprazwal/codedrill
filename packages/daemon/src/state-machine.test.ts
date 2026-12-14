import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicroDrill, NormalizedAgentEvent, WsServerMessage } from '@codedrill/shared';
import { DaemonStore } from './store.js';
import { isSlowCommand, SessionWaitStateMachine } from './state-machine.js';

function makeEvent(
  overrides: Partial<NormalizedAgentEvent> & { type: NormalizedAgentEvent['type'] },
): NormalizedAgentEvent {
  return {
    eventId: `evt-${Math.random().toString(36).slice(2)}`,
    timestampMs: Date.now(),
    source: 'antigravity',
    sessionId: 'child-sess-1',
    rootSessionId: 'root-sess-1',
    workspacePath: 'C:\\Users\\dev\\repo',
    metadata: {},
    ...overrides,
  };
}

function makeDrill(id = 'drill-1'): MicroDrill {
  return {
    type: 'execution_tracer',
    id,
    workspacePath: 'C:\\Users\\dev\\repo',
    filePath: 'src/app.ts',
    commitOrTurnRef: 'turn-1',
    riskScore: 80,
    estimatedSeconds: 30,
    conceptTag: 'async',
    title: 'Trace async handler',
    codeSnippet: {
      language: 'typescript',
      startLine: 1,
      lines: ['export async function run() {', '  return await Promise.resolve(42);', '}'],
      highlightedLines: [2],
    },
    explanation: 'Awaiting Promise.resolve(42) resolves to 42.',
    prompt: 'What does run() resolve to?',
    inputDescription: 'no args',
    options: ['42', 'undefined', 'Promise<42>'],
    correctOptionIndex: 0,
  };
}

describe('SessionWaitStateMachine', () => {
  const disposables: Array<() => void> = [];

  afterEach(() => {
    vi.useRealTimers();
    while (disposables.length > 0) {
      disposables.pop()?.();
    }
  });

  it('detects known slow commands', () => {
    expect(isSlowCommand('npm test')).toBe(true);
    expect(isSlowCommand('npx vitest run')).toBe(true);
    expect(isSlowCommand('pytest -q')).toBe(true);
    expect(isSlowCommand('cargo test --all')).toBe(true);
    expect(isSlowCommand('docker build -t app .')).toBe(true);
    expect(isSlowCommand('go test ./...')).toBe(true);
    expect(isSlowCommand('git status')).toBe(false);
  });

  it('keys sessions by rootSessionId || sessionId and transitions IDLE -> AGENT_WORKING -> DRILL_READY after warmup', () => {
    vi.useFakeTimers();
    const store = new DaemonStore(':memory:');
    store.saveDrill(makeDrill('drill-1'));
    const messages: WsServerMessage[] = [];

    const sm = new SessionWaitStateMachine({
      store,
      warmupMs: 12_000,
      emit: (m) => messages.push(m),
    });
    disposables.push(() => {
      sm.dispose();
      store.close();
    });

    const s1 = sm.handleEvent(makeEvent({ type: 'TURN_START' }));
    expect(s1.sessionId).toBe('root-sess-1');
    expect(s1.state).toBe('AGENT_WORKING');
    expect(messages.some((m) => m.type === 'SHOW_DRILL')).toBe(false);

    vi.advanceTimersByTime(11_999);
    expect(sm.getSession('root-sess-1')?.state).toBe('AGENT_WORKING');

    vi.advanceTimersByTime(1);
    expect(sm.getSession('root-sess-1')?.state).toBe('DRILL_READY');
    const showMsg = messages.find((m) => m.type === 'SHOW_DRILL');
    expect(showMsg).toBeDefined();
    if (showMsg?.type === 'SHOW_DRILL') {
      expect(showMsg.drill.id).toBe('drill-1');
    }
  });

  it('promotes immediately on invoke_subagent or slow command', () => {
    const store = new DaemonStore(':memory:');
    store.saveDrill(makeDrill('drill-fast'));
    const messages: WsServerMessage[] = [];

    const sm = new SessionWaitStateMachine({
      store,
      warmupMs: 12_000,
      emit: (m) => messages.push(m),
    });
    disposables.push(() => {
      sm.dispose();
      store.close();
    });

    sm.handleEvent(
      makeEvent({
        type: 'TOOL_START',
        metadata: { toolName: 'invoke_subagent' },
      }),
    );

    expect(sm.getSession('root-sess-1')?.state).toBe('DRILL_READY');
    expect(messages.some((m) => m.type === 'SHOW_DRILL')).toBe(true);
  });

  it('remains waiting on AGENT_STOP when fullyIdle is false, and emits AGENT_COMPLETED only when fullyIdle is true', () => {
    const store = new DaemonStore(':memory:');
    store.saveDrill(makeDrill('drill-stop'));
    const messages: WsServerMessage[] = [];

    const sm = new SessionWaitStateMachine({
      store,
      warmupMs: 12_000,
      emit: (m) => messages.push(m),
    });
    disposables.push(() => {
      sm.dispose();
      store.close();
    });

    sm.handleEvent(
      makeEvent({
        type: 'TOOL_START',
        metadata: { toolName: 'run_command', command: 'npm test' },
      }),
    );
    expect(sm.getSession('root-sess-1')?.state).toBe('DRILL_READY');

    // fullyIdle: false -> must remain DRILL_READY, no AGENT_COMPLETED
    sm.handleEvent(
      makeEvent({
        type: 'AGENT_STOP',
        metadata: { fullyIdle: false },
      }),
    );
    expect(sm.getSession('root-sess-1')?.state).toBe('DRILL_READY');
    expect(messages.some((m) => m.type === 'AGENT_COMPLETED')).toBe(false);

    // fullyIdle: true -> transitions to IDLE and emits AGENT_COMPLETED
    sm.handleEvent(
      makeEvent({
        type: 'AGENT_STOP',
        metadata: { fullyIdle: true, terminationReason: 'completed' },
      }),
    );
    expect(sm.getSession('root-sess-1')?.state).toBe('IDLE');
    const completed = messages.find((m) => m.type === 'AGENT_COMPLETED');
    expect(completed).toBeDefined();
    if (completed?.type === 'AGENT_COMPLETED') {
      expect(completed.terminationReason).toBe('completed');
    }
  });

  it('dispatches SHOW_DRILL when a drill becomes available while already DRILL_READY', () => {
    const store = new DaemonStore(':memory:');
    const messages: WsServerMessage[] = [];

    const sm = new SessionWaitStateMachine({
      store,
      warmupMs: 12_000,
      emit: (m) => messages.push(m),
    });
    disposables.push(() => {
      sm.dispose();
      store.close();
    });

    sm.handleEvent(
      makeEvent({
        type: 'TOOL_START',
        metadata: { toolName: 'invoke_subagent' },
      }),
    );
    expect(sm.getSession('root-sess-1')?.state).toBe('DRILL_READY');
    expect(messages.some((m) => m.type === 'SHOW_DRILL')).toBe(false);

    const lateDrill = makeDrill('drill-late');
    store.saveDrill(lateDrill);
    sm.onDrillAvailable(lateDrill.workspacePath, lateDrill);

    expect(messages.some((m) => m.type === 'SHOW_DRILL' && m.drill.id === 'drill-late')).toBe(true);
  });
});
