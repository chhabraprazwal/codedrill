import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DiffChangeKind,
  DiffDiagramEdge,
  DiffDiagramLayer,
  DiffDiagramNode,
  DiffSummaryDiagram,
  DiffSummaryDiagramSchema,
} from '@codedrill/shared';
import { DaemonStore } from './store.js';

export interface BuildDiffSummaryOptions {
  workspacePath?: string;
  store: DaemonStore;
  mutatedFiles?: string[];
  nowMs?: number;
}

interface RawFileChange {
  filePath: string;
  changeKind: DiffChangeKind;
  linesAdded: number;
  linesDeleted: number;
}

export function inferLayer(filePath: string): DiffDiagramLayer {
  const lower = filePath.replace(/\\/g, '/').toLowerCase();
  if (/(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[a-z]+$/.test(lower)) {
    return 'test';
  }
  if (/(^|\/)(ui|ui-canvas|components|views|pages|web|client)\//.test(lower) || /\.(tsx|jsx|css)$/.test(lower)) {
    return 'ui';
  }
  if (/(^|\/)(api|routes|server|middleware|controllers|handlers|mcp|http)\//.test(lower)) {
    return 'api';
  }
  if (/(^|\/)(data|db|store|storage|sql|ledger|models|migrations|repositories)\//.test(lower)) {
    return 'data';
  }
  return 'core';
}

function makeNodeId(filePath: string): string {
  return `node-${filePath.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'file'}`;
}

function runGitSafe(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function collectGitChanges(workspacePath: string): RawFileChange[] {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return [];
  }
  const inside = runGitSafe(workspacePath, ['rev-parse', '--is-inside-work-tree']);
  if (!inside || inside.trim() !== 'true') {
    return [];
  }

  const statusOut = runGitSafe(workspacePath, ['status', '--porcelain']);
  if (!statusOut || !statusOut.trim()) {
    return [];
  }

  const byFile = new Map<string, RawFileChange>();

  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    const xy = rawLine.slice(0, 2);
    let filePath = rawLine.slice(3).trim();
    // Handle renames "old -> new"
    if (filePath.includes(' -> ')) {
      filePath = filePath.split(' -> ').pop()!.trim();
    }
    filePath = filePath.replace(/^"|"$/g, '').replace(/\\/g, '/');
    if (!filePath) continue;

    let changeKind: DiffChangeKind = 'updated';
    if (xy.includes('D')) {
      changeKind = 'deleted';
    } else if (xy === '??' || xy.includes('A')) {
      changeKind = 'added';
    }

    byFile.set(filePath, {
      filePath,
      changeKind,
      linesAdded: 0,
      linesDeleted: 0,
    });
  }

  // Enrich with numstat from unstaged + staged diffs
  const numstatOutputs = [
    runGitSafe(workspacePath, ['diff', '--numstat']),
    runGitSafe(workspacePath, ['diff', '--cached', '--numstat']),
  ];

  for (const out of numstatOutputs) {
    if (!out) continue;
    for (const line of out.split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const added = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
      const deleted = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
      const filePath = parts.slice(2).join('\t').trim().replace(/\\/g, '/');
      const existing = byFile.get(filePath);
      if (existing) {
        existing.linesAdded += added;
        existing.linesDeleted += deleted;
      } else if (filePath) {
        byFile.set(filePath, {
          filePath,
          changeKind: deleted > 0 && added === 0 ? 'deleted' : 'updated',
          linesAdded: added,
          linesDeleted: deleted,
        });
      }
    }
  }

  // For untracked ('added') files with 0 linesAdded from git diff, estimate line count from disk
  for (const entry of byFile.values()) {
    if (entry.changeKind === 'added' && entry.linesAdded === 0) {
      try {
        const fullPath = path.resolve(workspacePath, entry.filePath);
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          const content = fs.readFileSync(fullPath, 'utf8');
          entry.linesAdded = content ? content.split(/\r?\n/).length : 0;
        }
      } catch {
        // ignore unreadable files
      }
    }
  }

  return Array.from(byFile.values()).slice(0, 12);
}

function buildLayerEdges(nodes: DiffDiagramNode[]): DiffDiagramEdge[] {
  const byLayer: Record<DiffDiagramLayer, DiffDiagramNode[]> = {
    ui: [],
    api: [],
    core: [],
    data: [],
    test: [],
  };

  for (const node of nodes) {
    byLayer[node.layer ?? 'core'].push(node);
  }

  const edges: DiffDiagramEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (from: DiffDiagramNode, to: DiffDiagramNode, label: string) => {
    if (from.id === to.id) return;
    const key = `${from.id}->${to.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({
      from: from.id,
      to: to.id,
      label,
      impacted: from.changeKind === 'deleted' || to.changeKind === 'deleted' || (to.riskScore ?? 0) >= 70,
    });
  };

  const layerPairs: Array<[DiffDiagramLayer, DiffDiagramLayer, string]> = [
    ['ui', 'api', 'calls'],
    ['api', 'core', 'delegates'],
    ['core', 'data', 'persists'],
    ['api', 'data', 'queries'],
    ['test', 'core', 'verifies'],
    ['test', 'api', 'verifies'],
  ];

  for (const [srcLayer, dstLayer, label] of layerPairs) {
    const sources = byLayer[srcLayer];
    const targets = byLayer[dstLayer];
    if (sources.length === 0 || targets.length === 0) continue;
    // Skip api -> data if core already bridges api -> core -> data
    if (srcLayer === 'api' && dstLayer === 'data' && byLayer.core.length > 0) continue;
    for (const src of sources.slice(0, 3)) {
      for (const dst of targets.slice(0, 2)) {
        addEdge(src, dst, label);
      }
    }
  }

  return edges;
}

export function buildDemoDiffSummary(
  workspacePath: string,
  drilledFiles: Set<string>,
  nowMs: number,
): DiffSummaryDiagram {
  const nodes: DiffDiagramNode[] = [
    {
      id: 'node-session-middleware',
      label: 'sessionMiddleware.ts',
      filePath: 'src/api/sessionMiddleware.ts',
      changeKind: 'updated',
      linesAdded: 14,
      linesDeleted: 4,
      summary: 'Enforces strict Bearer prefix and rejects empty tokens with 401 before calling verify().',
      riskScore: 76,
      drilled: drilledFiles.has('src/api/sessionMiddleware.ts'),
      layer: 'api',
    },
    {
      id: 'node-rate-limiter',
      label: 'rateLimiter.ts',
      filePath: 'src/api/rateLimiter.ts',
      changeKind: 'added',
      linesAdded: 38,
      linesDeleted: 0,
      summary: 'New per-client token bucket guard protecting auth & settlement endpoints.',
      riskScore: 86,
      drilled: drilledFiles.has('src/api/rateLimiter.ts'),
      layer: 'api',
    },
    {
      id: 'node-refresh-session',
      label: 'refreshSession.ts',
      filePath: 'src/auth/refreshSession.ts',
      changeKind: 'updated',
      linesAdded: 22,
      linesDeleted: 9,
      summary: 'Deduplicates concurrent token refreshes via a shared in-flight promise cleared in .finally().',
      riskScore: 90,
      drilled: drilledFiles.has('src/auth/refreshSession.ts'),
      layer: 'core',
    },
    {
      id: 'node-payment-ledger',
      label: 'paymentLedger.ts',
      filePath: 'src/data/paymentLedger.ts',
      changeKind: 'added',
      linesAdded: 45,
      linesDeleted: 0,
      summary: 'Adds idempotent settlement ledger rejecting blank keys and non-integer cent amounts.',
      riskScore: 82,
      drilled: drilledFiles.has('src/data/paymentLedger.ts'),
      layer: 'data',
    },
    {
      id: 'node-legacy-cookie-store',
      label: 'legacyCookieStore.ts',
      filePath: 'src/auth/legacyCookieStore.ts',
      changeKind: 'deleted',
      linesAdded: 0,
      linesDeleted: 64,
      summary: 'Removed deprecated unsigned cookie session store replaced by Bearer token refresh.',
      riskScore: 65,
      drilled: false,
      layer: 'data',
    },
  ];

  const edges: DiffDiagramEdge[] = [
    { from: 'node-rate-limiter', to: 'node-session-middleware', label: 'throttles', impacted: true },
    { from: 'node-session-middleware', to: 'node-refresh-session', label: 'refreshes token', impacted: true },
    { from: 'node-refresh-session', to: 'node-payment-ledger', label: 'authorizes', impacted: true },
    { from: 'node-refresh-session', to: 'node-legacy-cookie-store', label: 'replaced', impacted: true },
  ];

  return DiffSummaryDiagramSchema.parse({
    workspacePath,
    generatedAtMs: nowMs,
    totals: {
      added: nodes.filter((n) => n.changeKind === 'added').length,
      updated: nodes.filter((n) => n.changeKind === 'updated').length,
      deleted: nodes.filter((n) => n.changeKind === 'deleted').length,
      filesChanged: nodes.length,
    },
    nodes,
    edges,
  });
}

export function buildDiffSummaryDiagram(options: BuildDiffSummaryOptions): DiffSummaryDiagram {
  const workspacePath = options.workspacePath ?? '';
  const nowMs = options.nowMs ?? Date.now();
  const drilledFiles = options.store.getDrilledFilePaths(workspacePath || undefined);
  const storedDrills = options.store.getDrillsByWorkspace(workspacePath || undefined);

  const drillByFile = new Map<string, { riskScore: number; summary: string }>();
  for (const d of storedDrills) {
    const key = d.filePath.replace(/\\/g, '/');
    const existing = drillByFile.get(key);
    if (!existing || d.riskScore > existing.riskScore) {
      drillByFile.set(key, {
        riskScore: d.riskScore,
        summary: d.explanation || d.title,
      });
    }
  }

  const gitChanges = collectGitChanges(workspacePath);

  // Merge session mutatedFiles if not already in gitChanges
  if (gitChanges.length > 0 && options.mutatedFiles) {
    const known = new Set(gitChanges.map((c) => c.filePath));
    for (const mf of options.mutatedFiles) {
      const normalized = mf.replace(/\\/g, '/');
      if (normalized && !known.has(normalized)) {
        gitChanges.push({
          filePath: normalized,
          changeKind: 'updated',
          linesAdded: 0,
          linesDeleted: 0,
        });
        known.add(normalized);
      }
    }
  }

  // Fallback to rich demo diagram when no live git diff exists
  if (gitChanges.length === 0) {
    return buildDemoDiffSummary(workspacePath, drilledFiles, nowMs);
  }

  const nodes: DiffDiagramNode[] = gitChanges.map((change) => {
    const drillMeta = drillByFile.get(change.filePath);
    const baseName = path.posix.basename(change.filePath);
    const defaultSummary =
      change.changeKind === 'added'
        ? `Added ${baseName} (+${change.linesAdded} lines).`
        : change.changeKind === 'deleted'
          ? `Deleted ${baseName} (-${change.linesDeleted} lines).`
          : `Updated ${baseName} (+${change.linesAdded} / -${change.linesDeleted} lines).`;

    return {
      id: makeNodeId(change.filePath),
      label: baseName,
      filePath: change.filePath,
      changeKind: change.changeKind,
      linesAdded: change.linesAdded,
      linesDeleted: change.linesDeleted,
      summary: drillMeta?.summary ?? defaultSummary,
      riskScore: drillMeta?.riskScore,
      drilled: drilledFiles.has(change.filePath),
      layer: inferLayer(change.filePath),
    };
  });

  const edges = buildLayerEdges(nodes);

  return DiffSummaryDiagramSchema.parse({
    workspacePath,
    generatedAtMs: nowMs,
    totals: {
      added: nodes.filter((n) => n.changeKind === 'added').length,
      updated: nodes.filter((n) => n.changeKind === 'updated').length,
      deleted: nodes.filter((n) => n.changeKind === 'deleted').length,
      filesChanged: nodes.length,
    },
    nodes,
    edges,
  });
}
