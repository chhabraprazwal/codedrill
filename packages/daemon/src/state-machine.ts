import {
  MicroDrill,
  NormalizedAgentEvent,
  SessionWaitState,
  WsServerMessage,
} from '@codedrill/shared';
import { DaemonStore, normalizeWorkspacePath } from './store.js';

const SLOW_COMMAND_PATTERNS: RegExp[] = [
  /\bnpm\s+test\b/i,
  /\bnpm\s+run\s+test\b/i,
  /\bvitest\b/i,
  /\bjest\b/i,
  /\bpytest\b/i,
  /\bcargo\s+test\b/i,
  /\bdocker\s+build\b/i,
  /\bgo\s+test\b/i,
];

const WAIT_TRIGGER_TOOLS = new Set(['run_command', 'invoke_subagent']);

export function isSlowCommand(command?: string): boolean {
  if (!command) return false;
  return SLOW_COMMAND_PATTERNS.some((pattern) => pattern.test(command));
}

export function isImmediateDrillTool(toolName?: string, command?: string): boolean {
  if (toolName === 'invoke_subagent') return true;
  if (isSlowCommand(command)) return true;
  return false;
}

export interface StateMachineOptions {
  store: DaemonStore;
  warmupMs?: number;
  emit: (message: WsServerMessage) => void;
  now?: () => number;
}

interface InternalSession {
  state: SessionWaitState;
  warmupTimer: ReturnType<typeof setTimeout> | null;
  activeWaitMetricId: number | null;
}

export function getDefaultWarmupMs(): number {
  const raw = process.env.CODEDRILL_WARMUP_MS;
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 12_000;
}

export class SessionWaitStateMachine {
  private readonly store: DaemonStore;
  private readonly warmupMs: number;
  private readonly emit: (message: WsServerMessage) => void;
  private readonly now: () => number;
  private readonly sessions = new Map<string, InternalSession>();

  constructor(options: StateMachineOptions) {
    this.store = options.store;
    this.warmupMs = options.warmupMs ?? getDefaultWarmupMs();
    this.emit = options.emit;
    this.now = options.now ?? (() => Date.now());
  }

  getSessionKey(event: Pick<NormalizedAgentEvent, 'sessionId' | 'rootSessionId'>): string {
    return event.rootSessionId || event.sessionId;
  }

  getSession(sessionKey: string): SessionWaitState | null {
    const entry = this.sessions.get(sessionKey);
    return entry ? { ...entry.state, mutatedFiles: [...entry.state.mutatedFiles] } : null;
  }

  getAllSessions(): SessionWaitState[] {
    return Array.from(this.sessions.values()).map((entry) => ({
      ...entry.state,
      mutatedFiles: [...entry.state.mutatedFiles],
    }));
  }

  getActiveSession(): SessionWaitState | null {
    const all = this.getAllSessions();
    if (all.length === 0) return null;
    // Prefer non-IDLE session, then most recently updated
    all.sort((a, b) => {
      const aActive = a.state !== 'IDLE' ? 1 : 0;
      const bActive = b.state !== 'IDLE' ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.lastEventAtMs - a.lastEventAtMs;
    });
    return all[0] ?? null;
  }

  handleEvent(event: NormalizedAgentEvent): SessionWaitState {
    const key = this.getSessionKey(event);
    const ts = event.timestampMs || this.now();

    let entry = this.sessions.get(key);
    if (!entry) {
      entry = {
        state: {
          sessionId: key,
          workspacePath: event.workspacePath,
          source: event.source,
          state: 'IDLE',
          lastEventAtMs: ts,
          completedDuringDrill: false,
          mutatedFiles: [],
        },
        warmupTimer: null,
        activeWaitMetricId: null,
      };
      this.sessions.set(key, entry);
    }

    // Update basic metadata
    if (event.workspacePath) {
      entry.state.workspacePath = event.workspacePath;
    }
    entry.state.source = event.source;
    entry.state.lastEventAtMs = ts;

    switch (event.type) {
      case 'SESSION_START': {
        this.emitStateUpdate(entry.state);
        break;
      }

      case 'TURN_START': {
        this.enterActiveWait(entry, ts, event.metadata.toolName, event.metadata.command);
        break;
      }

      case 'TOOL_START': {
        const toolName = event.metadata.toolName;
        const command = event.metadata.command;
        if (toolName) {
          entry.state.activeToolName = toolName;
        }

        if (isImmediateDrillTool(toolName, command)) {
          // Ensure wait metric is started if coming from IDLE
          if (entry.state.state === 'IDLE') {
            entry.state.turnStartedAtMs = ts;
            entry.state.completedDuringDrill = false;
            entry.activeWaitMetricId = this.store.startWaitMetric(key, ts);
          }
          this.promoteToDrillReady(entry);
        } else if (toolName && WAIT_TRIGGER_TOOLS.has(toolName)) {
          this.enterActiveWait(entry, ts, toolName, command);
        } else {
          this.emitStateUpdate(entry.state);
        }
        break;
      }

      case 'FILE_MUTATED': {
        const filePath = event.metadata.filePath;
        if (filePath && !entry.state.mutatedFiles.includes(filePath)) {
          entry.state.mutatedFiles.push(filePath);
        }
        this.emitStateUpdate(entry.state);
        break;
      }

      case 'TOOL_END': {
        if (
          !event.metadata.toolName ||
          entry.state.activeToolName === event.metadata.toolName
        ) {
          entry.state.activeToolName = undefined;
        }
        this.emitStateUpdate(entry.state);
        break;
      }

      case 'TURN_STEP_END':
      case 'PERMISSION_WAIT': {
        this.emitStateUpdate(entry.state);
        break;
      }

      case 'AGENT_STOP': {
        if (event.metadata.fullyIdle === true) {
          this.transitionToIdle(entry, ts, event.metadata.terminationReason);
        } else {
          // Remain waiting if fullyIdle !== true
          this.emitStateUpdate(entry.state);
        }
        break;
      }
    }

    return { ...entry.state, mutatedFiles: [...entry.state.mutatedFiles] };
  }

  /**
   * Called when a new drill becomes available (e.g. from the pre-warm queue or POST /api/drills).
   * If any session in the same workspace is already DRILL_READY without a served drill, emit SHOW_DRILL immediately.
   */
  onDrillAvailable(workspacePath: string, drill?: MicroDrill): void {
    const normWs = normalizeWorkspacePath(workspacePath);
    for (const entry of this.sessions.values()) {
      if (
        entry.state.state === 'DRILL_READY' &&
        !entry.state.pendingDrillId &&
        (!normWs || normalizeWorkspacePath(entry.state.workspacePath) === normWs)
      ) {
        const candidate =
          drill ?? this.store.getNextPendingDrill(entry.state.workspacePath, this.now());
        if (candidate) {
          this.dispatchShowDrill(entry, candidate);
        }
      }
    }
  }

  /**
   * Called when a drill attempt is recorded so the session clears its pendingDrillId.
   */
  onDrillCompleted(drillId: string): void {
    for (const entry of this.sessions.values()) {
      if (entry.state.pendingDrillId === drillId) {
        entry.state.pendingDrillId = undefined;
        this.emitStateUpdate(entry.state);
      }
    }
  }

  private enterActiveWait(
    entry: InternalSession,
    ts: number,
    toolName?: string,
    command?: string,
  ): void {
    if (toolName) {
      entry.state.activeToolName = toolName;
    }

    if (entry.state.state === 'IDLE') {
      entry.state.state = 'AGENT_WORKING';
      entry.state.turnStartedAtMs = ts;
      entry.state.completedDuringDrill = false;
      entry.state.pendingDrillId = undefined;
      entry.activeWaitMetricId = this.store.startWaitMetric(entry.state.sessionId, ts);

      if (isImmediateDrillTool(toolName, command)) {
        this.promoteToDrillReady(entry);
        return;
      }

      this.scheduleWarmupTimer(entry);
      this.emitStateUpdate(entry.state);
    } else if (entry.state.state === 'AGENT_WORKING') {
      if (isImmediateDrillTool(toolName, command)) {
        this.promoteToDrillReady(entry);
      } else {
        this.emitStateUpdate(entry.state);
      }
    } else {
      // Already DRILL_READY or DRILLING
      this.emitStateUpdate(entry.state);
    }
  }

  private scheduleWarmupTimer(entry: InternalSession): void {
    this.clearWarmupTimer(entry);
    if (this.warmupMs <= 0) {
      this.promoteToDrillReady(entry);
      return;
    }
    entry.warmupTimer = setTimeout(() => {
      entry.warmupTimer = null;
      if (entry.state.state === 'AGENT_WORKING') {
        this.promoteToDrillReady(entry);
      }
    }, this.warmupMs);
    if (typeof entry.warmupTimer.unref === 'function') {
      entry.warmupTimer.unref();
    }
  }

  private clearWarmupTimer(entry: InternalSession): void {
    if (entry.warmupTimer !== null) {
      clearTimeout(entry.warmupTimer);
      entry.warmupTimer = null;
    }
  }

  private promoteToDrillReady(entry: InternalSession): void {
    this.clearWarmupTimer(entry);
    const alreadyReady = entry.state.state === 'DRILL_READY';
    entry.state.state = 'DRILL_READY';

    if (!alreadyReady || !entry.state.pendingDrillId) {
      const drill = this.store.getNextPendingDrill(entry.state.workspacePath, this.now());
      if (drill) {
        this.dispatchShowDrill(entry, drill);
      }
    }
    this.emitStateUpdate(entry.state);
  }

  private dispatchShowDrill(entry: InternalSession, drill: MicroDrill): void {
    const nowMs = this.now();
    this.store.markDrillServed(drill.id, nowMs);
    entry.state.pendingDrillId = drill.id;
    if (entry.activeWaitMetricId !== null) {
      this.store.markWaitMetricDrillServed(entry.activeWaitMetricId);
    }
    const queueDepth = this.store.getPendingDrillCount(entry.state.workspacePath, nowMs);
    this.emit({
      type: 'SHOW_DRILL',
      sessionId: entry.state.sessionId,
      drill,
      queueDepth,
    });
  }

  private transitionToIdle(
    entry: InternalSession,
    ts: number,
    terminationReason?: string,
  ): void {
    this.clearWarmupTimer(entry);
    const wasWaiting = entry.state.state !== 'IDLE';
    const hadPendingDrill = Boolean(entry.state.pendingDrillId);

    if (entry.activeWaitMetricId !== null) {
      this.store.finishWaitMetric(entry.activeWaitMetricId, ts);
      entry.activeWaitMetricId = null;
    }

    entry.state.state = 'IDLE';
    entry.state.activeToolName = undefined;
    entry.state.turnStartedAtMs = undefined;
    entry.state.pendingDrillId = undefined;
    entry.state.completedDuringDrill = hadPendingDrill;

    if (wasWaiting) {
      this.emit({
        type: 'AGENT_COMPLETED',
        sessionId: entry.state.sessionId,
        workspacePath: entry.state.workspacePath,
        timestampMs: ts,
        terminationReason,
      });
    }
    this.emitStateUpdate(entry.state);
  }

  private emitStateUpdate(session: SessionWaitState): void {
    this.emit({
      type: 'STATE_UPDATE',
      session: { ...session, mutatedFiles: [...session.mutatedFiles] },
    });
  }

  dispose(): void {
    for (const entry of this.sessions.values()) {
      this.clearWarmupTimer(entry);
    }
    this.sessions.clear();
  }
}
