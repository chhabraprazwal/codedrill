import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  ComprehensionDebtSummary,
  DiffSummaryDiagram,
  DrillResultSubmission,
  MicroDrill,
  SessionWaitState,
} from '@codedrill/shared';

export interface McpToolPayload {
  drill?: MicroDrill | null;
  debtSummary?: ComprehensionDebtSummary | null;
  sessionState?: SessionWaitState | null;
  diffDiagram?: DiffSummaryDiagram | null;
  queueDepth?: number;
  daemonOnline?: boolean;
  seeded?: boolean;
}

export interface McpHostBridge {
  isEmbedded: boolean;
  connected: boolean;
  recordDrillResult: (submission: DrillResultSubmission) => Promise<boolean>;
  fetchPendingDrill: () => Promise<McpToolPayload | null>;
  fetchDebtSummary: () => Promise<ComprehensionDebtSummary | null>;
  fetchDiffSummary: () => Promise<DiffSummaryDiagram | null>;
  seedDemoPack: () => Promise<McpToolPayload | null>;
  openFileInAuxPane: (filePath: string) => Promise<boolean>;
  destroy: () => void;
}

function isInsideIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function createMcpHostBridge(
  onToolPayload: (payload: McpToolPayload) => void,
  onConnected?: (bridge: McpHostBridge) => void,
): McpHostBridge {
  const embedded = isInsideIframe();
  let connected = false;
  let app: App | null = null;

  const bridge: McpHostBridge = {
    isEmbedded: embedded,
    get connected() {
      return connected;
    },
    async recordDrillResult(submission: DrillResultSubmission): Promise<boolean> {
      if (!app || !connected) return false;
      try {
        await app.callServerTool({
          name: 'record_drill_result',
          arguments: submission as unknown as Record<string, unknown>,
        });
        return true;
      } catch {
        return false;
      }
    },
    async fetchPendingDrill(): Promise<McpToolPayload | null> {
      if (!app || !connected) return null;
      try {
        const res = await app.callServerTool({
          name: 'get_pending_drill',
          arguments: {},
        });
        return (res?.structuredContent as McpToolPayload) ?? null;
      } catch {
        return null;
      }
    },
    async fetchDebtSummary(): Promise<ComprehensionDebtSummary | null> {
      if (!app || !connected) return null;
      try {
        const res = await app.callServerTool({
          name: 'get_comprehension_debt_summary',
          arguments: {},
        });
        const sc = res?.structuredContent as { debtSummary?: ComprehensionDebtSummary } | undefined;
        return sc?.debtSummary ?? null;
      } catch {
        return null;
      }
    },
    async fetchDiffSummary(): Promise<DiffSummaryDiagram | null> {
      if (!app || !connected) return null;
      try {
        const res = await app.callServerTool({
          name: 'get_diff_summary',
          arguments: {},
        });
        const sc = res?.structuredContent as { diffDiagram?: DiffSummaryDiagram } | undefined;
        return sc?.diffDiagram ?? null;
      } catch {
        return null;
      }
    },
    async seedDemoPack(): Promise<McpToolPayload | null> {
      if (!app || !connected) return null;
      try {
        const res = await app.callServerTool({
          name: 'seed_demo_pack',
          arguments: {},
        });
        return (res?.structuredContent as McpToolPayload) ?? null;
      } catch {
        return null;
      }
    },
    async openFileInAuxPane(filePath: string): Promise<boolean> {
      if (!app || !connected) return false;
      try {
        const normalized = filePath.replace(/\\/g, '/');
        const uri = normalized.startsWith('file://')
          ? normalized
          : normalized.startsWith('/')
            ? `file://${normalized}`
            : `file:///${normalized}`;
        const rawReq = app as unknown as {
          request?: (req: unknown, schema?: unknown) => Promise<{ isError?: boolean }>;
        };
        if (typeof rawReq.request === 'function') {
          const res = await rawReq.request({
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          });
          return !res?.isError;
        }
        return false;
      } catch {
        return false;
      }
    },
    destroy() {
      app = null;
      connected = false;
    },
  };

  if (embedded) {
    app = new App({ name: 'CodeDrill', version: '0.1.0' }, {});

    app.ontoolresult = (result) => {
      const sc = result?.structuredContent as McpToolPayload | undefined;
      if (sc && typeof sc === 'object') {
        onToolPayload(sc);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx?.theme) {
        applyDocumentTheme(ctx.theme);
      }
      if (ctx?.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    app
      .connect()
      .then(() => {
        connected = true;
        const ctx = app?.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        onConnected?.(bridge);
      })
      .catch(() => {
        connected = false;
      });
  }

  return bridge;
}
