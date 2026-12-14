import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ComprehensionDebtSummary,
  DiffSummaryDiagram,
  DrillResultSubmission,
  MicroDrill,
  SessionWaitState,
  WaitStateKind,
  WsServerMessage,
} from '@codedrill/shared';
import { DEMO_DEBT_SUMMARY, DEMO_DIFF_DIAGRAM, DEMO_DRILLS } from '../demoDrills';
import {
  createMcpHostBridge,
  type McpHostBridge,
  type McpToolPayload,
} from './mcpHost';

export type ConnectionMode = 'live' | 'connecting' | 'demo';

export interface InterruptState {
  active: boolean;
  sessionId?: string;
  workspacePath?: string;
  timestampMs?: number;
  terminationReason?: string;
}

export interface DaemonConnectionState {
  mode: ConnectionMode;
  activeDrill: MicroDrill | null;
  caughtUp: boolean;
  queueDepth: number;
  sessionState: SessionWaitState | null;
  debtSummary: ComprehensionDebtSummary;
  diffDiagram: DiffSummaryDiagram;
  streak: number;
  interrupt: InterruptState;
  demoIndex: number;
  selectDemoDrill: (index: number) => void;
  showOutro: () => void;
  nextDrill: () => void;
  replayDemoPack: () => Promise<void>;
  submitResult: (submission: DrillResultSubmission) => Promise<void>;
  dismissInterrupt: () => void;
  simulateInterrupt: () => void;
  refreshDebt: () => Promise<void>;
  refreshDiffDiagram: () => Promise<void>;
  openFile: (filePath: string) => Promise<void>;
}

const DEFAULT_DAEMON_HTTP =
  typeof window !== 'undefined' &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
  window.location.port !== '5173' &&
  window.location.protocol.startsWith('http')
    ? window.location.origin
    : 'http://127.0.0.1:48210';

const DEFAULT_DAEMON_WS = DEFAULT_DAEMON_HTTP.replace(/^http/, 'ws') + '/ws';

export function useDaemonConnection(): DaemonConnectionState {
  const [mode, setMode] = useState<ConnectionMode>('connecting');
  const [liveDrill, setLiveDrill] = useState<MicroDrill | null>(null);
  const [caughtUp, setCaughtUp] = useState<boolean>(false);
  const [queueDepth, setQueueDepth] = useState<number>(DEMO_DRILLS.length);
  const [sessionState, setSessionState] = useState<SessionWaitState | null>(null);
  const [debtSummary, setDebtSummary] = useState<ComprehensionDebtSummary>(DEMO_DEBT_SUMMARY);
  const [diffDiagram, setDiffDiagram] = useState<DiffSummaryDiagram>(DEMO_DIFF_DIAGRAM);
  const [streak, setStreak] = useState<number>(DEMO_DEBT_SUMMARY.currentStreak);
  const [interrupt, setInterrupt] = useState<InterruptState>({ active: false });
  const [demoIndex, setDemoIndex] = useState<number>(0);

  const wsRef = useRef<WebSocket | null>(null);
  const wsOpenRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const mcpBridgeRef = useRef<McpHostBridge | null>(null);
  const liveDrillIdRef = useRef<string | null>(null);
  const prevSessionWaitStateRef = useRef<WaitStateKind | null>(null);

  useEffect(() => {
    liveDrillIdRef.current = liveDrill?.id ?? null;
  }, [liveDrill]);

  const refreshDiffDiagram = useCallback(async () => {
    if (mcpBridgeRef.current?.connected) {
      const fromMcp = await mcpBridgeRef.current.fetchDiffSummary();
      if (fromMcp && Array.isArray(fromMcp.nodes)) {
        setDiffDiagram(fromMcp);
        return;
      }
    }
    try {
      const res = await fetch(`${DEFAULT_DAEMON_HTTP}/api/summary/diffs`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return;
      const data = (await res.json()) as DiffSummaryDiagram;
      if (data && Array.isArray(data.nodes)) {
        setDiffDiagram(data);
      }
    } catch {
      // Keep demo/cached diff diagram
    }
  }, []);

  const applyMcpSnapshot = useCallback(
    (payload: McpToolPayload, opts: { isBackgroundPoll?: boolean } = {}) => {
      if (payload.daemonOnline) {
        setMode('live');
      }
      if (typeof payload.queueDepth === 'number') {
        setQueueDepth(payload.queueDepth);
      }
      if (payload.debtSummary) {
        setDebtSummary(payload.debtSummary);
        setStreak(payload.debtSummary.currentStreak);
      }
      if (payload.diffDiagram && Array.isArray(payload.diffDiagram.nodes)) {
        setDiffDiagram(payload.diffDiagram);
      }
      if (payload.sessionState !== undefined) {
        const nextSession = payload.sessionState;
        const prevKind = prevSessionWaitStateRef.current;
        const nextKind = nextSession?.state ?? null;
        if (
          nextSession &&
          prevKind &&
          (prevKind === 'AGENT_WORKING' || prevKind === 'DRILL_READY' || prevKind === 'DRILLING') &&
          (nextKind === 'IDLE' || nextKind === 'AGENT_COMPLETED_HOLD')
        ) {
          setInterrupt({
            active: true,
            sessionId: nextSession.sessionId,
            workspacePath: nextSession.workspacePath,
            timestampMs: nextSession.lastEventAtMs,
          });
        } else if (nextKind === 'AGENT_WORKING' || nextKind === 'DRILL_READY') {
          setInterrupt({ active: false });
        }
        prevSessionWaitStateRef.current = nextKind;
        setSessionState(nextSession);
      }

      if (payload.drill) {
        // During background polling, never clobber an active in-progress drill
        if (!opts.isBackgroundPoll || liveDrillIdRef.current === null) {
          if (liveDrillIdRef.current !== payload.drill.id) {
            setLiveDrill(payload.drill);
          }
          setCaughtUp(false);
        }
      } else if (payload.daemonOnline && payload.drill === null) {
        if (!opts.isBackgroundPoll || liveDrillIdRef.current === null) {
          setLiveDrill(null);
          setCaughtUp(true);
        }
      }
    },
    [],
  );

  const fetchPending = useCallback(async () => {
    if (mcpBridgeRef.current?.connected) {
      const snapshot = await mcpBridgeRef.current.fetchPendingDrill();
      if (snapshot) {
        applyMcpSnapshot(snapshot, { isBackgroundPoll: false });
        return;
      }
    }
    try {
      const res = await fetch(`${DEFAULT_DAEMON_HTTP}/api/drills/pending`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { drill?: MicroDrill | null; queueDepth?: number };
      if (data.drill) {
        setLiveDrill(data.drill);
        setQueueDepth(data.queueDepth ?? 1);
        setCaughtUp(false);
      } else {
        setLiveDrill(null);
        setQueueDepth(0);
        setCaughtUp(true);
        void refreshDiffDiagram();
      }
    } catch {
      // Daemon offline — stay in demo mode
    }
  }, [applyMcpSnapshot, refreshDiffDiagram]);

  const refreshDebt = useCallback(async () => {
    if (mcpBridgeRef.current?.connected) {
      const fromMcp = await mcpBridgeRef.current.fetchDebtSummary();
      if (fromMcp) {
        setDebtSummary(fromMcp);
        setStreak(fromMcp.currentStreak);
        return;
      }
    }
    try {
      const res = await fetch(`${DEFAULT_DAEMON_HTTP}/api/debt`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return;
      const data = (await res.json()) as ComprehensionDebtSummary;
      if (data && typeof data.overallDebtScore === 'number') {
        setDebtSummary(data);
        setStreak(data.currentStreak);
      }
    } catch {
      // Keep existing/demo debt summary
    }
  }, []);

  useEffect(() => {
    let unmounted = false;
    let pollTimer: number | null = null;

    const bridge = createMcpHostBridge(
      (payload) => {
        if (unmounted) return;
        applyMcpSnapshot(payload, { isBackgroundPoll: false });
      },
      (connectedBridge) => {
        if (unmounted) return;
        // Hydrate live immediately when sidebar MCP App connects
        void connectedBridge.fetchPendingDrill().then((snapshot) => {
          if (!unmounted && snapshot) {
            applyMcpSnapshot(snapshot, { isBackgroundPoll: false });
          }
        });

        // Poll via MCP callServerTool when embedded and direct WS isn't open
        pollTimer = window.setInterval(() => {
          if (unmounted || wsOpenRef.current || !connectedBridge.connected) return;
          void connectedBridge.fetchPendingDrill().then((snapshot) => {
            if (!unmounted && snapshot) {
              applyMcpSnapshot(snapshot, { isBackgroundPoll: true });
            }
          });
        }, 2500);
      },
    );
    mcpBridgeRef.current = bridge;

    let attempt = 0;

    const connectWs = () => {
      if (unmounted) return;
      try {
        const ws = new WebSocket(DEFAULT_DAEMON_WS);
        wsRef.current = ws;

        ws.onopen = () => {
          if (unmounted) return;
          wsOpenRef.current = true;
          attempt = 0;
          setMode('live');
          void fetchPending();
          void refreshDebt();
          void refreshDiffDiagram();
        };

        ws.onmessage = (event) => {
          if (unmounted) return;
          try {
            const msg = JSON.parse(String(event.data)) as WsServerMessage;
            switch (msg.type) {
              case 'SHOW_DRILL':
                setLiveDrill(msg.drill);
                setQueueDepth(msg.queueDepth);
                setCaughtUp(false);
                setInterrupt({ active: false });
                break;
              case 'AGENT_COMPLETED':
                setInterrupt({
                  active: true,
                  sessionId: msg.sessionId,
                  workspacePath: msg.workspacePath,
                  timestampMs: msg.timestampMs,
                  terminationReason: msg.terminationReason,
                });
                break;
              case 'STATE_UPDATE':
                prevSessionWaitStateRef.current = msg.session.state;
                setSessionState(msg.session);
                if (msg.debtSummary) {
                  setDebtSummary(msg.debtSummary);
                  setStreak(msg.debtSummary.currentStreak);
                }
                if (msg.session.state === 'AGENT_WORKING' || msg.session.state === 'DRILL_READY') {
                  setInterrupt({ active: false });
                }
                break;
              case 'DRILL_RECORDED':
                setStreak(msg.streak);
                setDebtSummary(msg.debtSummary);
                break;
            }
          } catch {
            // Ignore malformed message
          }
        };

        ws.onerror = () => {
          ws.close();
        };

        ws.onclose = () => {
          if (unmounted) return;
          wsOpenRef.current = false;
          // Only fall back to demo mode if MCP bridge is not connected live
          if (!mcpBridgeRef.current?.connected) {
            setMode('demo');
          }
          const delay = Math.min(1000 * Math.pow(2, attempt), 15000);
          attempt += 1;
          reconnectTimerRef.current = window.setTimeout(connectWs, delay);
        };
      } catch {
        wsOpenRef.current = false;
        if (!mcpBridgeRef.current?.connected) {
          setMode('demo');
        }
      }
    };

    connectWs();

    return () => {
      unmounted = true;
      wsOpenRef.current = false;
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
      bridge.destroy();
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, [applyMcpSnapshot, fetchPending, refreshDebt, refreshDiffDiagram]);

  const submitResult = useCallback(
    async (submission: DrillResultSubmission) => {
      // Optimistically update local streak & debt stats
      setStreak((prev) => (submission.correct ? prev + 1 : 0));
      setDebtSummary((prev) => {
        const total = prev.totalDrillsCompleted + 1;
        const correct = prev.correctCount + (submission.correct ? 1 : 0);
        return {
          ...prev,
          totalDrillsCompleted: total,
          correctCount: correct,
          accuracyRate: total > 0 ? correct / total : prev.accuracyRate,
          currentStreak: submission.correct ? prev.currentStreak + 1 : 0,
        };
      });

      if (mcpBridgeRef.current?.connected) {
        const ok = await mcpBridgeRef.current.recordDrillResult(submission);
        if (ok) {
          void refreshDebt();
          return;
        }
      }

      if (mode === 'live') {
        try {
          await fetch(`${DEFAULT_DAEMON_HTTP}/api/drills/${encodeURIComponent(submission.drillId)}/result`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(submission),
            signal: AbortSignal.timeout(2000),
          });
          void refreshDebt();
        } catch {
          // Offline fallback already updated locally
        }
      }
    },
    [mode, refreshDebt],
  );

  const nextDrill = useCallback(() => {
    if (mode === 'live' || mcpBridgeRef.current?.connected) {
      setLiveDrill(null);
      liveDrillIdRef.current = null;
      void fetchPending();
    } else {
      if (demoIndex + 1 >= DEMO_DRILLS.length) {
        setCaughtUp(true);
      } else {
        setDemoIndex((prev) => prev + 1);
      }
    }
  }, [mode, demoIndex, fetchPending]);

  const replayDemoPack = useCallback(async () => {
    if (mcpBridgeRef.current?.connected) {
      const res = await mcpBridgeRef.current.seedDemoPack();
      if (res) {
        setCaughtUp(false);
        liveDrillIdRef.current = null;
        applyMcpSnapshot(res, { isBackgroundPoll: false });
        void refreshDebt();
        void refreshDiffDiagram();
        return;
      }
    }
    if (mode === 'live') {
      try {
        await fetch(`${DEFAULT_DAEMON_HTTP}/api/demo/seed?force=1`, {
          method: 'POST',
          signal: AbortSignal.timeout(2500),
        });
      } catch {
        // Ignore if daemon doesn't support seed
      }
      setCaughtUp(false);
      liveDrillIdRef.current = null;
      await fetchPending();
      void refreshDebt();
      void refreshDiffDiagram();
    } else {
      setDemoIndex(0);
      setCaughtUp(false);
    }
  }, [mode, applyMcpSnapshot, fetchPending, refreshDebt, refreshDiffDiagram]);

  const selectDemoDrill = useCallback((index: number) => {
    setDemoIndex(index % DEMO_DRILLS.length);
    setCaughtUp(false);
  }, []);

  const showOutro = useCallback(() => {
    setCaughtUp(true);
    void refreshDiffDiagram();
  }, [refreshDiffDiagram]);

  const dismissInterrupt = useCallback(() => {
    setInterrupt({ active: false });
  }, []);

  const simulateInterrupt = useCallback(() => {
    setInterrupt({
      active: true,
      sessionId: 'demo-session',
      workspacePath: debtSummary.workspacePath,
      timestampMs: Date.now(),
      terminationReason: 'completed',
    });
  }, [debtSummary.workspacePath]);

  const openFile = useCallback(async (filePath: string) => {
    if (mcpBridgeRef.current?.connected) {
      await mcpBridgeRef.current.openFileInAuxPane(filePath);
    }
  }, []);

  const activeDrill =
    caughtUp
      ? null
      : mode === 'live'
        ? liveDrill
        : DEMO_DRILLS[demoIndex % DEMO_DRILLS.length];

  return {
    mode,
    activeDrill,
    caughtUp,
    queueDepth,
    sessionState,
    debtSummary,
    diffDiagram,
    streak,
    interrupt,
    demoIndex,
    selectDemoDrill,
    showOutro,
    nextDrill,
    replayDemoPack,
    submitResult,
    dismissInterrupt,
    simulateInterrupt,
    refreshDebt,
    refreshDiffDiagram,
    openFile,
  };
}
