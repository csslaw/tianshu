import { useGT } from "gt-react";
import type { VibeLearningKnowledgeEdge, VibeLearningKnowledgeNode } from "@t3tools/contracts";
import { ExpandIcon, Maximize2Icon, Minimize2Icon, MinusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { Button } from "~/components/ui/button";
import { useTheme } from "~/hooks/useTheme";
import { useUiText } from "~/i18n/useUiText";
import {
  defaults,
  type GraphPreferences,
  GraphDisplay,
  GraphFinder,
  LocalGraphControls,
  TypeLegend,
} from "./KnowledgeGraphControls";
import {
  buildKnowledgeGraphAnalysis,
  groupColor,
  localLayout,
  nodeColor,
  type Direction,
  type KnowledgeGraph,
} from "./knowledgeGraphLayout";
import {
  followLabels,
  graphLabels,
  graphScene,
  type GraphPoint,
  type GraphSize,
} from "./knowledgeGraphView";
import { projectToScreen, useGraphNavigation } from "./useGraphNavigation";

interface Selection {
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (id: string | null) => void;
  readonly noteTypes?: Readonly<Record<string, string>> | undefined;
}

function useGraphAnalysis(
  nodes: readonly VibeLearningKnowledgeNode[],
  edges: readonly VibeLearningKnowledgeEdge[],
) {
  const [seed, setSeed] = useState(0);
  const { graph, orphanNodeIds } = buildKnowledgeGraphAnalysis({ nodes, edges, layoutSeed: seed });
  return { graph, orphanCount: orphanNodeIds.length, shuffle: () => setSeed((n) => n + 1) };
}

export function KnowledgeGraphCanvas(
  props: Selection & {
    readonly nodes: readonly VibeLearningKnowledgeNode[];
    readonly edges: readonly VibeLearningKnowledgeEdge[];
  },
) {
  const uiText = useUiText();
  const [preferences, setPreferences] = useState(defaults);
  const { nodes, edges } = props;
  const { graph, orphanCount, shuffle } = useGraphAnalysis(nodes, edges);
  if (!nodes.length) {
    return (
      <div className="flex h-full min-h-80 items-center justify-center rounded-xl border border-dashed border-border/70 bg-card/30 p-6 text-center text-sm text-muted-foreground">
        {uiText(
          "Save concepts from Vibe Learning or extract your history to grow the knowledge graph.",
        )}
      </div>
    );
  }
  return (
    <GraphSurface
      graph={graph}
      preferences={preferences}
      setPreferences={setPreferences}
      key={graph.nodes().join("\0")}
      orphanCount={orphanCount}
      noteTypes={props.noteTypes}
      selectedNodeId={props.selectedNodeId}
      onSelectNode={props.onSelectNode}
      shuffle={shuffle}
    />
  );
}

function textMeasurer() {
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx) ctx.font = `400 12px ${getComputedStyle(document.body).fontFamily}`;
  const cache = new Map<string, number>();
  return (text: string) => {
    const width = cache.get(text);
    if (width !== undefined) return width;
    const result = ctx?.measureText(text).width ?? text.length * 12;
    cache.set(text, result);
    return result;
  };
}

// Isolate the layout from the per-pointer camera and hover state for React Compiler.
function useLocalGraph(graph: KnowledgeGraph, root: string | null) {
  const [depth, setDepth] = useState(1);
  const [direction, setDirection] = useState<Direction>("both");
  const layout = root ? localLayout(graph, root, depth, direction) : null;
  return { layout, depth, setDepth, direction, setDirection };
}

function useGraphScene(
  graph: KnowledgeGraph,
  size: GraphSize,
  local: ReturnType<typeof localLayout> | null,
  nodeSize: number,
  orphans: boolean,
) {
  const [allLinks, setAllLinks] = useState(false);
  const [measure] = useState(textMeasurer);
  const scene = graphScene(graph, size, { local, allLinks, orphans, nodeSize, measure });
  return { scene, measure, allLinks, setAllLinks };
}

function arrow(from: GraphPoint, to: GraphPoint) {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < from.r + to.r + 11) return "";
  const x = dx / distance,
    y = dy / distance;
  const tipX = to.x - x * (to.r + 2),
    tipY = to.y - y * (to.r + 2);
  return `M${tipX - 4 * x + 2 * y},${tipY - 4 * y - 2 * x}L${tipX},${tipY}l${-4 * x - 2 * y},${-4 * y + 2 * x}`;
}

function GraphSurface({
  graph,
  noteTypes,
  selectedNodeId,
  onSelectNode,
  shuffle,
  orphanCount,
  preferences,
  setPreferences,
}: Selection & {
  readonly graph: KnowledgeGraph;
  readonly orphanCount: number;
  readonly preferences: GraphPreferences;
  readonly setPreferences: (value: GraphPreferences) => void;
  readonly shuffle: () => void;
}) {
  const gt = useGT();
  const uiText = useUiText();
  const dark = useTheme().resolvedTheme === "dark";
  const [expanded, setExpanded] = useState(false);
  const expandLabel = expanded ? gt("Restore panel size") : gt("Maximize panel");
  const [localRoot, setLocalRoot] = useState<string | null>(null);
  const selected = selectedNodeId && graph.hasNode(selectedNodeId) ? selectedNodeId : null;
  const root = localRoot && graph.hasNode(localRoot) ? localRoot : null;
  const local = !!root;
  const nav = useGraphNavigation(
    (id) => {
      if (local) setLocalRoot(id);
      onSelectNode(id);
    },
    local,
    graph,
  );
  if (local && selected && root !== selected) {
    setLocalRoot(selected);
    nav.reset();
  }
  const { size, camera } = nav;
  const { nodeSize, orphans } = preferences;
  const { layout, depth, setDepth, direction, setDirection } = useLocalGraph(graph, root);
  const { scene, measure, allLinks, setAllLinks } = useGraphScene(
    graph,
    size,
    layout,
    nodeSize,
    orphans,
  );
  const anchors = scene.points.map((p) => projectToScreen(p, camera));
  const points = nav.displaced
    ? scene.points.map((p) => projectToScreen(nav.project(p), camera))
    : anchors;
  const byId = new Map(points.map((p) => [p.id, p]));
  const focus =
    nav.hover ?? (selected && byId.has(selected) && (!local || depth === 1) ? selected : null);
  const caption = focus ?? root;
  const near = new Set<string>();
  if (caption) {
    for (const e of scene.links) {
      if (e.from === caption) near.add(e.to);
      if (e.to === caption) near.add(e.from);
    }
  }
  const title = (id: string) => graph.getNodeAttribute(id, "node").title;
  const restingLabels = graphLabels(
    anchors,
    size,
    focus,
    near,
    preferences.labels,
    camera.zoom,
    title,
    measure,
  );
  const labels = nav.displaced ? followLabels(restingLabels, byId, size) : restingLabels;
  const count = gt("{nodes} nodes · {links} connections", {
    nodes: points.length,
    links: scene.links.length,
  });
  const accent = dark ? "#b3a0f6" : "#7352cb";
  const legend =
    noteTypes && preferences.mode === "domain"
      ? Object.entries(noteTypes).map(([type, label], i) => ({
          type,
          label,
          color: groupColor(i, dark),
        }))
      : [];
  const strong: string[] = [],
    weak: string[] = [],
    bridges: string[] = [];
  for (const e of scene.links) {
    const a = byId.get(e.from)!,
      b = byId.get(e.to)!;
    let d = `M${a.x},${a.y}L${b.x},${b.y}`;
    if (preferences.arrows) d += arrow(a, b) + (e.mutual ? arrow(b, a) : "");
    if (caption === a.id || caption === b.id) strong.push(d);
    else if (
      graph.getNodeAttribute(a.id, "clusterId") !== graph.getNodeAttribute(b.id, "clusterId")
    )
      bridges.push(d);
    else weak.push(d);
  }
  const crowded = points.length > 75;
  const lineSize = preferences.lines * (crowded ? 0.83 : 1.2);
  return (
    <div
      className="@container/map relative flex h-full min-h-52 w-full flex-col overflow-hidden rounded-xl border border-border/60 bg-(--map-bg) [--map-bg:color-mix(in_srgb,var(--background),var(--foreground)_2%)] dark:[--map-bg:color-mix(in_srgb,var(--background),var(--foreground)_8%)]"
      data-graph-expanded={expanded || undefined}
      onKeyDownCapture={(e) => {
        if (expanded && e.key === "Escape" && e.currentTarget.contains(e.target as Node)) {
          e.preventDefault();
          e.stopPropagation();
          setExpanded(false);
        }
      }}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 px-2">
        <div className="flex min-w-0 items-center gap-1">
          <GraphFinder
            graph={graph}
            includeOrphans={orphans || !graph.size}
            onFind={(id) => {
              if (local) {
                nav.reset();
                setLocalRoot(id);
                onSelectNode(id);
                return;
              }
              const neighborhood = scene.points.filter(
                (n) => n.id === id || graph.areNeighbors(id, n.id),
              );
              nav.frame(neighborhood);
              onSelectNode(id);
            }}
          />
          {local || selected ? (
            <LocalGraphControls
              graph={graph}
              root={root}
              direction={direction}
              onDirection={(value) => {
                nav.reset();
                setDirection(value);
              }}
              allLinks={allLinks}
              onAllLinks={setAllLinks}
              depth={depth}
              onDepth={(n) => {
                nav.reset();
                setDepth(n);
              }}
              onToggle={() => {
                if (local) nav.restore();
                else nav.save();
                setLocalRoot(local ? null : selected);
              }}
            />
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {legend.length > 0 && (
            <div className="mr-3 hidden items-center gap-3 text-xs text-muted-foreground @min-[64rem]/map:flex">
              <TypeLegend items={legend} />
            </div>
          )}
          <GraphDisplay
            wiki={!!noteTypes}
            legend={legend}
            value={preferences}
            onChange={(v) => {
              if (preferences.orphans !== v.orphans) {
                nav.reset();
                if (!v.orphans && selected && !graph.degree(selected)) onSelectNode(null);
              }
              setPreferences(v);
            }}
            shuffle={() => {
              nav.reset();
              shuffle();
            }}
            orphanCount={local ? 0 : orphanCount}
            canHide={graph.size > 0}
          />
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-muted"
            title={expandLabel}
            aria-label={expandLabel}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
        </div>
      </div>
      <svg
        {...nav.bind}
        data-graph-moving={nav.moving || undefined}
        className="min-h-0 w-full flex-1 cursor-grab touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
        tabIndex={0}
        role="group"
        aria-label={uiText("Knowledge Graph")}
        viewBox={
          size.width && size.height
            ? `${-size.width / 2} ${-size.height / 2} ${size.width} ${size.height}`
            : undefined
        }
      >
        <g fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
          <path
            d={bridges.join("")}
            stroke="var(--muted-foreground)"
            strokeOpacity={focus ? 0.06 : crowded ? 0.16 : 0.42}
            strokeWidth={lineSize}
          />
          <path
            d={weak.join("")}
            stroke="var(--muted-foreground)"
            strokeOpacity={focus ? 0.09 : crowded ? 0.31 : 0.42}
            strokeWidth={lineSize}
          />
          <path
            d={strong.join("")}
            stroke={accent}
            strokeOpacity={0.8}
            strokeWidth={lineSize * 1.35}
          />
        </g>
        {points.map((p) => {
          const primary = p.id === focus;
          const active = primary || (focus && near.has(p.id));
          const ring = p.id === selected || p.id === root;
          const attrs = graph.getNodeAttributes(p.id);
          const fill =
            primary || ring
              ? accent
              : (legend.find((entry) => entry.type === attrs.node.domain)?.color ??
                nodeColor(attrs, preferences.mode, dark));
          return (
            <g
              key={p.id}
              data-graph-node={p.id}
              className="cursor-pointer"
              transform={`translate(${p.x} ${p.y})`}
              opacity={active || ring ? 1 : focus ? 0.18 : 0.96}
            >
              <circle r={Math.max(p.r + 2, 8)} fill="transparent" />
              {ring && <circle r={p.r + 3.2} fill="none" stroke={accent} strokeWidth={1.3} />}
              <circle
                className="motion-safe:transition-[r] motion-safe:duration-200 motion-safe:ease-out"
                r={p.r + (primary ? 1 : 0)}
                fill={
                  active && !primary && !ring && preferences.mode === "plain"
                    ? "var(--foreground)"
                    : fill
                }
                stroke="var(--map-bg)"
                strokeWidth={1}
              />
            </g>
          );
        })}
        <g
          className="cursor-pointer"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="12"
          fontWeight="400"
          stroke="var(--map-bg)"
          strokeWidth={4}
          strokeLinejoin="round"
          paintOrder="stroke"
        >
          {labels.map((l) => (
            <text
              key={l.id}
              data-graph-label={l.id}
              pointerEvents="bounding-box"
              x={l.x}
              y={l.y}
              fill={l.id === focus ? accent : "var(--foreground)"}
              fillOpacity={
                focus || !crowded ? 1 : local ? 0.88 : Math.min(0.88, camera.zoom * 0.72)
              }
            >
              {l.text}
            </text>
          ))}
        </g>
      </svg>
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3 text-xs text-muted-foreground">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 tabular-nums">
          {caption ? (
            <div className="flex min-w-0 items-center gap-2">
              <Tooltip>
                <TooltipTrigger render={<span className="truncate font-medium text-foreground" />}>
                  {title(caption)}
                </TooltipTrigger>
                <TooltipPopup>{title(caption)}</TooltipPopup>
              </Tooltip>
              <span className="shrink-0">{gt("{count} neighbors", { count: near.size })}</span>
            </div>
          ) : null}
          {local || !caption ? <span className="truncate">{count}</span> : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={uiText("Zoom out")}
            title={uiText("Zoom out")}
            onClick={() => nav.zoom(0.8)}
          >
            <MinusIcon />
          </Button>
          <span className="min-w-10 text-center tabular-nums">
            {Math.round(camera.zoom * 100)}%
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={uiText("Zoom in")}
            title={uiText("Zoom in")}
            onClick={() => nav.zoom(1.25)}
          >
            <PlusIcon />
          </Button>
          <span className="mx-1 h-3.5 border-l border-border" />
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={uiText("Fit graph")}
            title={uiText("Fit graph")}
            onClick={nav.reset}
          >
            <ExpandIcon />
          </Button>
        </div>
      </div>
    </div>
  );
}
