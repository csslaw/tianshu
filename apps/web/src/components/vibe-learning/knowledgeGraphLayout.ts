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

export function nodeColor(node: NodeData, mode: GraphColorMode, dark: boolean) {
  if (mode === "plain") return "var(--muted-foreground)";
  if (mode === "mastery") {
    if (node.node.mastery === "mastered") return dark ? "#34d399" : "#059669";
    if (node.node.mastery === "understood") return dark ? "#60a5fa" : "#2563eb";
    return dark ? "#fbbf24" : "#b67517";
  }
  const palette = dark ? DARK : LIGHT;
  return palette[(mode === "domain" ? node.domainIndex : node.clusterId) % palette.length]!;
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

export function buildKnowledgeGraphAnalysis(input: {
  readonly nodes: ReadonlyArray<VibeLearningKnowledgeNode>;
  readonly edges: ReadonlyArray<VibeLearningKnowledgeEdge>;
  readonly layoutSeed?: number;
}) {
  const graph: KnowledgeGraph = new UndirectedGraph({ allowSelfLoops: false });
  const domains = [...new Set(input.nodes.map((n) => n.domain || "General knowledge"))];
  const domainIds = new Map(domains.map((d, i) => [d, i]));
  const connected = connectedNodeIds(input.nodes, input.edges);
  const orphanNodeIds: string[] = [];
  const seed = input.layoutSeed ?? 0;
  const add = (node: VibeLearningKnowledgeNode) => {
    const index = graph.order;
    const angle = index * 2.399963 + seed * 1.31;
    const radius = Math.sqrt(index + 1) * 4;
    const domainIndex = domainIds.get(node.domain || "General knowledge")!;
    graph.addNode(node.id, {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      node,
      domainIndex,
      clusterId: domainIndex,
      incoming: 0,
    });
  };
  const isolated: VibeLearningKnowledgeNode[] = [];
  for (const node of input.nodes) {
    if (connected.has(node.id)) add(node);
    else isolated.push(node);
  }
  for (const { fromId: from, toId: to } of input.edges) {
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
        !groupLargeGraphs || communities[from] === communities[to] ? 1 : 0.16,
      settings: {
        gravity: groupLargeGraphs ? 0.08 : 1.2,
        scalingRatio: 6,
        strongGravityMode: true,
        slowDown: 2,
        barnesHutOptimize: graph.order > 80,
      },
    });
  }
  // Isolated notes must not set the camera bounds for the connected graph.
  for (const node of isolated) {
    orphanNodeIds.push(node.id);
    add(node);
  }
  return { graph, orphanNodeIds };
}

export function localLayers(graph: KnowledgeGraph, root: string, depth: number) {
  const visited = new Set([root]);
  const layers: string[][] = [[root]];
  for (let step = 0; step < depth; step++) {
    const next: string[] = [];
    for (const id of layers[step]!) {
      graph.forEachNeighbor(id, (neighbor) => {
        if (visited.has(neighbor)) return;
        visited.add(neighbor);
        next.push(neighbor);
      });
    }
    if (!next.length) break;
    layers.push(next);
  }
  return layers;
}
