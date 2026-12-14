import React, { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ExternalLink,
  GitBranch,
  ShieldAlert,
} from 'lucide-react';
import type {
  DiffChangeKind,
  DiffDiagramLayer,
  DiffDiagramNode,
  DiffSummaryDiagram,
} from '@codedrill/shared';

interface DiffDiagramProps {
  diagram: DiffSummaryDiagram;
  onOpenFile?: (filePath: string) => void;
}

const LAYER_ORDER: DiffDiagramLayer[] = ['ui', 'api', 'core', 'data', 'test'];

const LAYER_LABELS: Record<DiffDiagramLayer, string> = {
  ui: 'UI LAYER',
  api: 'API / EDGE',
  core: 'CORE LOGIC',
  data: 'DATA / STORE',
  test: 'TESTS',
};

const CHANGE_THEME: Record<
  DiffChangeKind,
  {
    label: string;
    stroke: string;
    strokeSelected: string;
    fill: string;
    badgeFill: string;
    badgeStroke: string;
    badgeText: string;
    htmlBadge: string;
  }
> = {
  added: {
    label: 'ADDED',
    stroke: '#34d399',
    strokeSelected: '#6ee7b7',
    fill: '#06281e',
    badgeFill: '#064e3b',
    badgeStroke: '#34d399',
    badgeText: '#6ee7b7',
    htmlBadge: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40',
  },
  updated: {
    label: 'UPDATED',
    stroke: '#fbbf24',
    strokeSelected: '#fde68a',
    fill: '#271c07',
    badgeFill: '#451a03',
    badgeStroke: '#fbbf24',
    badgeText: '#fcd34d',
    htmlBadge: 'bg-amber-400/20 text-amber-300 border-amber-400/45',
  },
  deleted: {
    label: 'DELETED',
    stroke: '#fb7185',
    strokeSelected: '#fda4af',
    fill: '#2a0b14',
    badgeFill: '#4c0519',
    badgeStroke: '#fb7185',
    badgeText: '#fda4af',
    htmlBadge: 'bg-rose-500/20 text-rose-300 border-rose-400/45',
  },
};

interface Point {
  x: number;
  y: number;
}

function evalCubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

function splitFilePath(filePath: string): { basename: string; parentDir: string } {
  const norm = filePath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx <= 0) {
    return { basename: norm, parentDir: '.' };
  }
  return {
    basename: norm.slice(idx + 1),
    parentDir: norm.slice(0, idx),
  };
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

export const DiffDiagram: React.FC<DiffDiagramProps> = ({ diagram, onOpenFile }) => {
  const [selectedId, setSelectedId] = useState<string | null>(diagram.nodes[0]?.id ?? null);

  const layout = useMemo(() => {
    const byLayer = new Map<DiffDiagramLayer, DiffDiagramNode[]>();
    for (const node of diagram.nodes) {
      const layer: DiffDiagramLayer = node.layer ?? 'core';
      const list = byLayer.get(layer) ?? [];
      list.push(node);
      byLayer.set(layer, list);
    }

    const activeLayers = LAYER_ORDER.filter((l) => (byLayer.get(l)?.length ?? 0) > 0);

    const COL_W = 228;
    const COL_GAP = 136;
    const NODE_H = 92;
    const ROW_GAP = 72;
    const PAD_X = 28;
    const PAD_Y = 52;
    const PAD_BOTTOM = 28;

    const positions = new Map<
      string,
      {
        x: number;
        y: number;
        w: number;
        h: number;
        colIdx: number;
        rowIdx: number;
        node: DiffDiagramNode;
      }
    >();

    let maxRows = 1;
    activeLayers.forEach((layer, colIdx) => {
      const list = byLayer.get(layer) ?? [];
      maxRows = Math.max(maxRows, list.length);
      list.forEach((node, rowIdx) => {
        const x = PAD_X + colIdx * (COL_W + COL_GAP);
        const y = PAD_Y + rowIdx * (NODE_H + ROW_GAP);
        positions.set(node.id, { x, y, w: COL_W, h: NODE_H, colIdx, rowIdx, node });
      });
    });

    const canvasW = Math.max(
      560,
      PAD_X * 2 + activeLayers.length * COL_W + Math.max(0, activeLayers.length - 1) * COL_GAP,
    );
    const canvasH = Math.max(
      210,
      PAD_Y + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP + PAD_BOTTOM,
    );

    // Count cross-column fan-out per source node so sibling labels stagger cleanly
    const crossOutCounts = new Map<string, number>();
    const crossOutIndex = new Map<string, number>();
    for (const edge of diagram.edges) {
      const fromPos = positions.get(edge.from);
      const toPos = positions.get(edge.to);
      if (fromPos && toPos && fromPos.colIdx !== toPos.colIdx) {
        crossOutCounts.set(edge.from, (crossOutCounts.get(edge.from) ?? 0) + 1);
      }
    }

    const renderedEdges = diagram.edges
      .map((edge, idx) => {
        const fromPos = positions.get(edge.from);
        const toPos = positions.get(edge.to);
        if (!fromPos || !toPos) return null;

        let d: string;
        let labelPos: Point;

        if (fromPos.colIdx === toPos.colIdx) {
          const rowDiff = toPos.rowIdx - fromPos.rowIdx;
          if (Math.abs(rowDiff) === 1) {
            // Adjacent in same column: clean vertical edge touching top/bottom centers
            const cx = fromPos.x + fromPos.w / 2;
            const goingDown = rowDiff > 0;
            const startY = goingDown ? fromPos.y + fromPos.h : fromPos.y;
            const endY = goingDown ? toPos.y - 4 : toPos.y + toPos.h + 4;
            d = `M ${cx} ${startY} L ${cx} ${endY}`;
            labelPos = { x: cx, y: (startY + endY) / 2 };
          } else {
            // Skip >= 1 intermediate node: bow smoothly into the right gutter
            const start: Point = { x: fromPos.x + fromPos.w, y: fromPos.y + fromPos.h / 2 };
            const end: Point = { x: toPos.x + toPos.w + 4, y: toPos.y + toPos.h / 2 };
            const gutterX = fromPos.x + fromPos.w + 46;
            const c1: Point = { x: gutterX, y: start.y };
            const c2: Point = { x: gutterX, y: end.y };
            d = `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`;
            labelPos = evalCubicBezier(start, c1, c2, end, 0.5);
          }
        } else {
          // Cross-column smooth cubic Bezier
          const goingRight = toPos.colIdx > fromPos.colIdx;
          const start: Point = {
            x: goingRight ? fromPos.x + fromPos.w : fromPos.x,
            y: fromPos.y + fromPos.h / 2,
          };
          const end: Point = {
            x: goingRight ? toPos.x - 4 : toPos.x + toPos.w + 4,
            y: toPos.y + toPos.h / 2,
          };
          const dx = Math.abs(end.x - start.x);
          const dir = goingRight ? 1 : -1;
          const c1: Point = { x: start.x + dir * dx * 0.45, y: start.y };
          const c2: Point = { x: end.x - dir * dx * 0.45, y: end.y };
          d = `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`;

          // Stagger t along the Bezier when multiple edges fan out from the same source
          const totalOut = crossOutCounts.get(edge.from) ?? 1;
          const outIdx = crossOutIndex.get(edge.from) ?? 0;
          crossOutIndex.set(edge.from, outIdx + 1);
          const t =
            totalOut === 1
              ? 0.5
              : totalOut === 2
                ? outIdx === 0
                  ? 0.42
                  : 0.58
                : 0.36 + (0.28 * outIdx) / (totalOut - 1);

          labelPos = evalCubicBezier(start, c1, c2, end, t);
        }

        return {
          key: `${edge.from}-${edge.to}-${idx}`,
          edge,
          d,
          labelPos,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    return {
      activeLayers,
      positions,
      renderedEdges,
      canvasW,
      canvasH,
      COL_W,
      COL_GAP,
      PAD_X,
      PAD_Y,
      PAD_BOTTOM,
    };
  }, [diagram.nodes, diagram.edges]);

  const selectedNode = diagram.nodes.find((n) => n.id === selectedId) ?? diagram.nodes[0] ?? null;

  return (
    <div className="space-y-4">
      {/* Header + Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Workspace Diff Architecture Diagram
          </h3>
          <span className="text-[11px] font-code text-slate-500">
            ({diagram.totals.filesChanged} files)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-400/35">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            Added ({diagram.totals.added})
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border bg-amber-400/15 text-amber-300 border-amber-400/40">
            <span className="w-2 h-2 rounded-full bg-amber-400" />
            Updated ({diagram.totals.updated})
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border bg-rose-500/15 text-rose-300 border-rose-400/35">
            <span className="w-2 h-2 rounded-full bg-rose-400" />
            Deleted ({diagram.totals.deleted})
          </span>
        </div>
      </div>

      {/* Responsive Layered SVG Architecture Canvas */}
      <div className="rounded-xl border border-slate-800 bg-[#080d17] overflow-x-auto p-2">
        <svg
          viewBox={`0 0 ${layout.canvasW} ${layout.canvasH}`}
          className="w-full h-auto block"
          style={
            layout.activeLayers.length >= 5
              ? { minWidth: `${Math.min(layout.canvasW, 980)}px` }
              : undefined
          }
          role="img"
          aria-label="Workspace Diff Architecture Diagram"
        >
          <defs>
            <marker
              id="cd-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
            </marker>
            <marker
              id="cd-arrow-active"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#818cf8" />
            </marker>
          </defs>

          {/* LAYER 1: Column Guide Lanes + Headers */}
          <g>
            {layout.activeLayers.map((layer, colIdx) => {
              const colX = layout.PAD_X + colIdx * (layout.COL_W + layout.COL_GAP);
              return (
                <g key={layer}>
                  <rect
                    x={colX - 8}
                    y={12}
                    width={layout.COL_W + 16}
                    height={layout.canvasH - 24}
                    rx={14}
                    fill="#0f172a"
                    fillOpacity={0.35}
                    stroke="#1e293b"
                    strokeWidth={1}
                  />
                  <text
                    x={colX + 4}
                    y={32}
                    fill="#64748b"
                    fontSize={10}
                    fontWeight={700}
                    letterSpacing="0.08em"
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {LAYER_LABELS[layer]}
                  </text>
                </g>
              );
            })}
          </g>

          {/* LAYER 2: Directed Edge Curves (always behind node cards) */}
          <g>
            {layout.renderedEdges.map(({ key, edge, d }) => {
              const isHighlighted =
                edge.impacted || edge.from === selectedId || edge.to === selectedId;
              return (
                <path
                  key={key}
                  d={d}
                  fill="none"
                  stroke={isHighlighted ? '#818cf8' : '#475569'}
                  strokeWidth={isHighlighted ? 2.2 : 1.6}
                  strokeDasharray={edge.impacted ? undefined : '5 4'}
                  markerEnd={isHighlighted ? 'url(#cd-arrow-active)' : 'url(#cd-arrow)'}
                />
              );
            })}
          </g>

          {/* LAYER 3: Interactive Node Cards */}
          <g>
            {Array.from(layout.positions.values()).map(({ x, y, w, h, node }) => {
              const theme = CHANGE_THEME[node.changeKind];
              const isSelected = selectedNode?.id === node.id;
              const { basename, parentDir } = splitFilePath(node.filePath);
              const primaryTitle = truncateText(
                node.label && node.label !== basename ? node.label : basename,
                25,
              );
              const secondarySubtitle = truncateText(
                node.label && node.label !== basename ? node.filePath : parentDir,
                node.drilled ? 19 : 29,
              );

              const badgeW = node.changeKind === 'added' ? 52 : 64;

              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(node.id);
                    }
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  {/* Selection glow ring */}
                  {isSelected && (
                    <rect
                      x={x - 3}
                      y={y - 3}
                      width={w + 6}
                      height={h + 6}
                      rx={15}
                      fill="none"
                      stroke="#818cf8"
                      strokeWidth={2}
                      strokeOpacity={0.85}
                    />
                  )}

                  {/* Card body */}
                  <rect
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    rx={12}
                    fill={theme.fill}
                    stroke={isSelected ? theme.strokeSelected : theme.stroke}
                    strokeWidth={isSelected ? 1.8 : 1.3}
                  />

                  {/* Top-left changeKind badge */}
                  <rect
                    x={x + 12}
                    y={y + 11}
                    width={badgeW}
                    height={19}
                    rx={5}
                    fill={theme.badgeFill}
                    stroke={theme.badgeStroke}
                    strokeOpacity={0.5}
                    strokeWidth={1}
                  />
                  <text
                    x={x + 12 + badgeW / 2}
                    y={y + 24}
                    textAnchor="middle"
                    fill={theme.badgeText}
                    fontSize={9.5}
                    fontWeight={700}
                    letterSpacing="0.04em"
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {theme.label}
                  </text>

                  {/* Top-right +N / -M line counts */}
                  <text
                    x={x + w - 12}
                    y={y + 24}
                    textAnchor="end"
                    fontSize={10.5}
                    fontWeight={600}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {node.linesAdded > 0 && (
                      <tspan fill="#6ee7b7">+{node.linesAdded}</tspan>
                    )}
                    {node.linesAdded > 0 && node.linesDeleted > 0 && (
                      <tspan fill="#64748b"> </tspan>
                    )}
                    {node.linesDeleted > 0 && (
                      <tspan fill="#fda4af">-{node.linesDeleted}</tspan>
                    )}
                  </text>

                  {/* Primary title (basename or symbol label) */}
                  <text
                    x={x + 12}
                    y={y + 54}
                    fill="#f8fafc"
                    fontSize={13}
                    fontWeight={700}
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {primaryTitle}
                  </text>

                  {/* Muted subtitle (parent dir — never duplicates basename) */}
                  <text
                    x={x + 12}
                    y={y + 74}
                    fill="#94a3b8"
                    fontSize={10.5}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {secondarySubtitle}
                  </text>

                  {/* Drilled checkmark pill */}
                  {node.drilled && (
                    <g>
                      <rect
                        x={x + w - 62}
                        y={y + 62}
                        width={50}
                        height={18}
                        rx={9}
                        fill="#064e3b"
                        stroke="#34d399"
                        strokeOpacity={0.5}
                        strokeWidth={1}
                      />
                      <text
                        x={x + w - 37}
                        y={y + 74}
                        textAnchor="middle"
                        fill="#6ee7b7"
                        fontSize={9.5}
                        fontWeight={600}
                        fontFamily="ui-sans-serif, system-ui, sans-serif"
                      >
                        ✓ Drilled
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>

          {/* LAYER 4: Edge Label Pills (top layer, sitting cleanly in whitespace gaps) */}
          <g>
            {layout.renderedEdges.map(({ key, edge, labelPos }) => {
              if (!edge.label) return null;
              const isHighlighted =
                edge.impacted || edge.from === selectedId || edge.to === selectedId;
              const pillText = truncateText(edge.label, 20);
              const pillW = Math.max(46, pillText.length * 6.4 + 16);
              const pillH = 20;

              return (
                <g key={`lbl-${key}`}>
                  <rect
                    x={labelPos.x - pillW / 2}
                    y={labelPos.y - pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={6}
                    fill="#0d1117"
                    stroke={isHighlighted ? '#6366f1' : '#334155'}
                    strokeWidth={1}
                  />
                  <text
                    x={labelPos.x}
                    y={labelPos.y + 3.5}
                    textAnchor="middle"
                    fill={isHighlighted ? '#c7d2fe' : '#cbd5e1'}
                    fontSize={10}
                    fontWeight={500}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {pillText}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {/* Selected Node Inspector */}
      {selectedNode && (
        <motion.div
          key={selectedNode.id}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-slate-800 bg-slate-950/75 p-4 flex flex-wrap items-start justify-between gap-3"
        >
          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${CHANGE_THEME[selectedNode.changeKind].htmlBadge}`}
              >
                {CHANGE_THEME[selectedNode.changeKind].label}
              </span>
              <button
                type="button"
                onClick={() => onOpenFile?.(selectedNode.filePath)}
                className="inline-flex items-center gap-1 font-code text-xs text-indigo-300 hover:text-indigo-200 transition-colors cursor-pointer"
              >
                {selectedNode.filePath}
                <ExternalLink className="w-3 h-3" />
              </button>
              {typeof selectedNode.riskScore === 'number' && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                  <ShieldAlert className="w-3 h-3" /> Risk {Math.round(selectedNode.riskScore)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">{selectedNode.summary}</p>
          </div>
          <div className="flex items-center gap-2 font-code text-xs shrink-0">
            <span className="px-2 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
              +{selectedNode.linesAdded}
            </span>
            <span className="px-2 py-1 rounded-md bg-rose-500/15 text-rose-300 border border-rose-500/25">
              -{selectedNode.linesDeleted}
            </span>
          </div>
        </motion.div>
      )}
    </div>
  );
};
