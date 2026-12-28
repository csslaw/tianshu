import type { VibeLearningKnowledgeEdge, VibeLearningKnowledgeNode } from "@t3tools/contracts";
import { UndirectedGraph } from "graphology";
import louvain from "graphology-communities-louvain";
import forceAtlas2 from "graphology-layout-forceatlas2";

export type GraphColorMode = "plain" | "domain" | "cluster" | "mastery";
export interface Point {
  readonly x: number;
  readonly y: number;
}

interface NodeData extends Point {
  readonly node: VibeLearningKnowledgeNode;
  readonly overview: Point;
  readonly domainIndex: number;
  readonly clusterId: number;
  readonly incoming: number;
}

interface Link {
  readonly from: string;
  readonly to: string;
  readonly mutual: boolean;
}

export type KnowledgeGraph = UndirectedGraph<NodeData, Link>;
export interface NearDuplicateSuggestion {
  readonly a: VibeLearningKnowledgeNode;
  readonly b: VibeLearningKnowledgeNode;
  readonly score: number;
}

const DARK = [
  "#ab9be7",
  "#72beb3",
  "#e8b376",
  "#80b2de",
  "#da90a5",
  "#bbca89",
  "#b5a6cf",
  "#81c1db",
];
const LIGHT = [
  "#7761b3",
  "#35887e",
  "#b37934",
  "#447bab",
  "#b65d78",
  "#708745",
  "#8270a1",
  "#3988a0",
];

export function groupColor(index: number, dark: boolean) {
  const palette = dark ? DARK : LIGHT;
  return palette[index % palette.length]!;
}

export function nodeColor(node: NodeData, mode: GraphColorMode, dark: boolean) {
  if (mode === "plain") return "var(--muted-foreground)";
  if (mode === "mastery") {
    if (node.node.mastery === "mastered") return dark ? "#34d399" : "#059669";
    if (node.node.mastery === "understood") return dark ? "#60a5fa" : "#2563eb";
    return dark ? "#fbbf24" : "#b67517";
  }
  return groupColor(mode === "domain" ? node.domainIndex : node.clusterId, dark);
}

function normalizeTitleKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()（）【】「」"'""'']/g, "")
    .replace(/\s+/g, " ");
}

function tokenizeTitle(value: string): ReadonlySet<string> {
  const out = new Set<string>();
  const lower = value.toLowerCase();
  for (const tok of lower.match(/[a-z0-9][a-z0-9_.-]{1,}/g) ?? []) {
    out.add(tok);
  }
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      out.add(run);
      continue;
    }
    for (let i = 0; i <= run.length - 2; i += 1) {
      out.add(run.slice(i, i + 2));
    }
  }
  return out;
}

export function detectNearDuplicateNodes(
  nodes: ReadonlyArray<VibeLearningKnowledgeNode>,
): ReadonlyArray<NearDuplicateSuggestion> {
  const suggestions: NearDuplicateSuggestion[] = [];
  const entries = nodes.map((node) => ({
    node,
    keys: new Set([node.title, ...node.aliases].map(normalizeTitleKey).filter(Boolean)),
    tokens: tokenizeTitle(`${node.title} ${node.aliases.join(" ")}`),
  }));

  for (let i = 0; i < entries.length; i += 1) {
    const left = entries[i]!;
    for (let j = i + 1; j < entries.length; j += 1) {
      const right = entries[j]!;
      let exactAliasHit = false;
      for (const k of left.keys) {
        if (right.keys.has(k)) {
          exactAliasHit = true;
          break;
        }
      }
      if (exactAliasHit) {
        suggestions.push({ a: left.node, b: right.node, score: 1 });
        continue;
      }
      if (left.tokens.size === 0 || right.tokens.size === 0) continue;
      let shared = 0;
      for (const tok of left.tokens) {
        if (right.tokens.has(tok)) shared += 1;
      }
      const union = left.tokens.size + right.tokens.size - shared;
      const jaccard = union > 0 ? shared / union : 0;
      if (jaccard >= 0.65) {
        suggestions.push({ a: left.node, b: right.node, score: jaccard });
      }
    }
  }
  return suggestions.sort((x, y) => y.score - x.score);
}

export function connectedNodeIds(
  nodes: ReadonlyArray<VibeLearningKnowledgeNode>,
  edges: ReadonlyArray<VibeLearningKnowledgeEdge>,
) {
  const ids = new Set(nodes.map((n) => n.id));
  const connected = new Set<string>();
  for (const { fromId, toId } of edges) {
    if (fromId !== toId && ids.has(fromId) && ids.has(toId)) {
      connected.add(fromId);
      connected.add(toId);
    }
  }
  return connected;
}

function compareKeys(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Relax the overview in a unit disk once. Keep the original cluster coordinates for local views.
function arrangeOverview(graph: KnowledgeGraph) {
  const points = graph.mapNodes((id, { x, y }) => ({ id, x, y, dx: 0, dy: 0 }));
  const count = points.length;
  const cx = points.reduce((sum, p) => sum + p.x, 0) / count;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / count;
  const radius = Math.max(1, ...points.map((p) => Math.hypot(p.x - cx, p.y - cy)));
  for (const p of points) {
    p.x = (p.x - cx) / radius;
    p.y = (p.y - cy) / radius;
  }
  // Rotate the repulsion sample on large graphs to bound work per note.
  const stride = Math.ceil(count / 512);
  const steps = count > 25 ? 12 : 0;
  for (let step = 0; step < steps; step++) {
    const start = step % stride;
    const samples = Math.ceil((count - start) / stride);
    for (const p of points) {
      let dx = 0,
        dy = 0;
      for (let i = start; i < count; i += stride) {
        const q = points[i]!;
        const x = p.x - q.x,
          y = p.y - q.y;
        const force = 1 / (0.007 + x * x + y * y);
        dx += x * force;
        dy += y * force;
      }
      p.dx = dx / samples - p.x;
      p.dy = dy / samples - p.y;
    }
    for (const p of points) {
      p.x += p.dx * 0.18;
      p.y += p.dy * 0.18;
    }
  }
  const limit = Math.max(0.01, ...points.map((p) => Math.hypot(p.x, p.y)));
  for (const { id, x, y } of points) {
    // Give the outer branches more space without scaling the two axes independently.
    const scale = (count <= 25 ? 0.9 : 0.56 + (0.44 * (x * x + y * y)) / (limit * limit)) / limit;
    graph.setNodeAttribute(id, "overview", { x: x * scale, y: y * scale });
  }
}

export function buildKnowledgeGraphAnalysis(input: {
  readonly nodes: ReadonlyArray<VibeLearningKnowledgeNode>;
  readonly edges: ReadonlyArray<VibeLearningKnowledgeEdge>;
  readonly layoutSeed?: number;
}) {
  const graph: KnowledgeGraph = new UndirectedGraph({ allowSelfLoops: false });
  // Wiki results are ranked by recent reads. Keep that changing order out of the simulation.
  const nodes = input.nodes.toSorted(
    (a, b) => compareKeys(a.domain, b.domain) || compareKeys(a.id, b.id),
  );
  const edges = input.edges.toSorted(
    (a, b) => compareKeys(a.fromId, b.fromId) || compareKeys(a.toId, b.toId),
  );
  const domains = [...new Set(nodes.map((n) => n.domain || "General knowledge"))];
  const domainIds = new Map(domains.map((d, i) => [d, i]));
  const connected = connectedNodeIds(nodes, edges);
  const orphanNodeIds: string[] = [];
  const seed = input.layoutSeed ?? 0;
  const add = (node: VibeLearningKnowledgeNode) => {
    const index = graph.order;
    const angle = index * 2.399963 + seed * 1.31;
    const radius = Math.sqrt(index + 1) * 4;
    const domainIndex = domainIds.get(node.domain || "General knowledge")!;
    graph.addNode(node.id, {
      overview: { x: 0, y: 0 },
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      node,
      domainIndex,
      clusterId: domainIndex,
      incoming: 0,
    });
  };
  const isolated: VibeLearningKnowledgeNode[] = [];
  for (const node of nodes) {
    if (connected.has(node.id)) add(node);
    else isolated.push(node);
  }
  for (const { fromId: from, toId: to } of edges) {
    if (from === to || !graph.hasNode(from) || !graph.hasNode(to)) continue;
    // A backlink adds a direction, not another spring or stroke.
    if (graph.hasEdge(from, to)) {
      const existing = graph.getEdgeAttributes(from, to);
      if (existing.from === from || existing.mutual) continue;
      graph.setEdgeAttribute(from, to, "mutual", true);
    } else {
      graph.addEdge(from, to, { from, to, mutual: false });
    }
    graph.updateNodeAttribute(to, "incoming", (n) => (n ?? 0) + 1);
  }
  if (graph.size) {
    const communities = louvain(graph, { randomWalk: false });
    const groupLargeGraphs = graph.order > 25;
    graph.forEachNode((id, p) => {
      const clusterId = communities[id]!;
      const angle = clusterId * 2.399963 + seed * 1.31;
      const radius = groupLargeGraphs ? Math.sqrt(clusterId + 1) * 90 : 0;
      graph.mergeNodeAttributes(id, {
        clusterId,
        x: p.x + Math.cos(angle) * radius,
        y: p.y + Math.sin(angle) * radius,
      });
    });
    forceAtlas2.assign(graph, {
      iterations: graph.order > 80 ? 120 : 65,
      getEdgeWeight: (_key, _attrs, from, to) =>
        !groupLargeGraphs || communities[from] === communities[to] ? 1 : 0.35,
      settings: {
        gravity: groupLargeGraphs ? 0.08 : 1.2,
        scalingRatio: 6,
        strongGravityMode: true,
        slowDown: 2,
        barnesHutOptimize: graph.order > 80,
      },
    });
    arrangeOverview(graph);
  }
  // Isolated notes must not set the camera bounds for the connected graph.
  for (const node of isolated) {
    orphanNodeIds.push(node.id);
    add(node);
  }
  return { graph, orphanNodeIds };
}

export type Direction = "both" | "incoming" | "outgoing";

function follows(link: Link, id: string, direction: Direction) {
  return (
    direction === "both" || link.mutual || (direction === "incoming" ? link.to : link.from) === id
  );
}

export function localLayers(
  graph: KnowledgeGraph,
  root: string,
  depth: number,
  direction: Direction = "both",
) {
  const visited = new Set([root]);
  const layers: string[][] = [[root]];
  for (let step = 0; step < depth; step++) {
    const next: string[] = [];
    for (const id of layers[step]!) {
      graph.forEachNeighbor(id, (neighbor) => {
        if (visited.has(neighbor) || !follows(graph.getEdgeAttributes(id, neighbor), id, direction))
          return;
        visited.add(neighbor);
        next.push(neighbor);
      });
    }
    if (!next.length) break;
    layers.push(next);
  }
  return layers;
}

export function localLayout(
  graph: KnowledgeGraph,
  root: string,
  depth: number,
  direction: Direction = "both",
) {
  const layers = localLayers(graph, root, depth, direction);
  const levels = new Map(layers.flatMap((ids, i) => ids.map((id) => [id, i] as const)));
  const links: Link[] = [];
  const paths: Link[] = [];
  graph.forEachEdge((_, link) => {
    const from = levels.get(link.from),
      to = levels.get(link.to);
    if (from === undefined || to === undefined) return;
    links.push(link);
    if (Math.abs(from - to) === 1 && follows(link, from < to ? link.from : link.to, direction))
      paths.push(link);
  });
  return { points: localPositions(graph, root, layers, links), paths, links };
}

// Shorter chords cross fewer spokes. Bound the swap pass to small one-hop neighborhoods.
function shortenChords(root: string, near: { id: string }[], links: Link[]) {
  if (near.length < 4 || near.length > 48 || links.length === near.length) return;
  const chords = links.filter((e) => e.from !== root && e.to !== root);
  const cost = () => {
    const order = new Map(near.map((p, i) => [p.id, i]));
    let sum = 0;
    for (const { from, to } of chords) {
      const distance = Math.abs(order.get(from)! - order.get(to)!);
      sum += Math.min(distance, near.length - distance);
    }
    return sum;
  };
  let best = cost();
  for (let i = 0; i < near.length; i++) {
    for (let j = i + 1; j < near.length; j++) {
      const a = near[i]!,
        b = near[j]!;
      [near[i], near[j]] = [b, a];
      const next = cost();
      if (next < best) best = next;
      else [near[i], near[j]] = [a, b];
    }
  }
}

function localPositions(graph: KnowledgeGraph, root: string, layers: string[][], links: Link[]) {
  const origin = { id: root, x: 0, y: 0 };
  const center = graph.getNodeAttributes(root);
  if (layers.length < 3) {
    const near = (layers[1] ?? [])
      .map((id) => {
        const { x, y } = graph.getNodeAttributes(id);
        return {
          id,
          angle: Math.atan2(y - center.y, x - center.x),
          dist: Math.hypot(x - center.x, y - center.y),
        };
      })
      .sort((a, b) => a.angle - b.angle);
    shortenChords(root, near, links);
    const max = Math.max(1, ...near.map((p) => p.dist));
    return [
      origin,
      ...near.map(({ id, dist }, i) => {
        const angle = near.length === 1 ? 0.3 : (2 * Math.PI * (i + 0.38)) / near.length - Math.PI;
        const radius = 0.48 + 0.47 * Math.sqrt(dist / max);
        return { id, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
      }),
    ];
  }
  // Keep the note pinned and solve just the visible links, without moving the global graph.
  const local = new UndirectedGraph<Point & { fixed: boolean }>();
  const ids = layers.flat();
  for (const id of ids) {
    const { x, y } = graph.getNodeAttributes(id);
    local.addNode(id, { x: x - center.x, y: y - center.y, fixed: id === root });
  }
  for (const { from, to } of links) local.addEdge(from, to);
  forceAtlas2.assign(local, {
    iterations: 65,
    settings: {
      gravity: 0.1,
      scalingRatio: 6,
      strongGravityMode: true,
      barnesHutOptimize: ids.length > 120,
    },
  });
  const extent = (axis: "x" | "y") =>
    Math.max(1, ...ids.map((id) => Math.abs(local.getNodeAttribute(id, axis))));
  const width = extent("x"),
    height = extent("y");
  return ids.map((id) => {
    const x = local.getNodeAttribute(id, "x") / width;
    const y = local.getNodeAttribute(id, "y") / height;
    const distance = Math.hypot(x, y);
    const scale = distance ? Math.pow(Math.min(1, distance), 0.76) / distance : 1;
    return { id, x: x * scale, y: y * scale };
  });
}
