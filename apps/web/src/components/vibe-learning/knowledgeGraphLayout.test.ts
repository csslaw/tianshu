import type { VibeLearningKnowledgeEdge, VibeLearningKnowledgeNode } from "@t3tools/contracts";
import { graphScene, graphLabels, zoomAt } from "./knowledgeGraphView.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildKnowledgeGraphAnalysis,
  localLayers,
  localLayout,
  nodeColor,
} from "./knowledgeGraphLayout.ts";

const makeNode = (
  id: string,
  title: string,
  domain: string,
  mastery: VibeLearningKnowledgeNode["mastery"] = "introduced",
): VibeLearningKnowledgeNode => ({
  id,
  title,
  aliases: [],
  domain,
  summary: `${title} summary`,
  keyPoints: [],
  pitfalls: [],
  mastery,
  sources: [],
  reviewCount: 0,
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
});

describe("buildKnowledgeGraphAnalysis", () => {
  it("computes coordinates, Louvain clusters, orphan detection, and mastery colors", () => {
    const nodes = [
      makeNode("a", "事件溯源", "架构", "mastered"),
      makeNode("b", "Outbox 模式", "架构", "understood"),
      makeNode("c", "孤立概念", "前端", "introduced"),
    ];
    const edges: VibeLearningKnowledgeEdge[] = [
      {
        id: "e1",
        fromId: "a",
        toId: "b",
        kind: "extends",
        reason: "事件落盘保障",
        createdAt: "2026-12-09T00:00:00.000Z",
      },
    ];

    const analysis = buildKnowledgeGraphAnalysis({
      nodes,
      edges: [
        ...edges,
        { ...edges[0]!, id: "reverse", fromId: "b", toId: "a" },
        { ...edges[0]!, id: "self", toId: "a" },
        { ...edges[0]!, id: "filtered", toId: "absent" },
      ],
    });

    expect(analysis.graph.order).toBe(3);
    expect(analysis.graph.size).toBe(1);
    expect(analysis.orphanNodeIds).toEqual(["c"]);
    expect(Number.isFinite(analysis.graph.getNodeAttribute("a", "x"))).toBe(true);
    expect(nodeColor(analysis.graph.getNodeAttributes("a"), "mastery", true)).toBe("#34d399");
    const connected = buildKnowledgeGraphAnalysis({
      nodes: nodes.slice(0, 2),
      edges,
    });
    expect(analysis.graph.getNodeAttribute("a", "x")).toBe(
      connected.graph.getNodeAttribute("a", "x"),
    );
    expect(analysis.graph.getEdgeAttributes("a", "b").mutual).toBe(true);
    expect(localLayers(analysis.graph, "a", 1, "incoming")).toEqual([["a"], ["b"]]);
    expect(localLayers(analysis.graph, "a", 1, "outgoing")).toEqual([["a"], ["b"]]);
    expect(analysis.graph.getNodeAttribute("a", "incoming")).toBe(1);
    const { points } = graphScene(
      analysis.graph,
      { width: 500, height: 360 },
      { local: null, orphans: false, nodeSize: 1, measure: (s) => s.length * 10 },
    );
    expect(points.map((p) => p.id)).toEqual(["a", "b"]);
    expect(
      points.every((p) => p.r < 10 && Math.abs(p.x) + p.r < 250 && Math.abs(p.y) + p.r < 180),
    ).toBe(true);
  });

  it("walks both directions once per hop and ignores disconnected notes", () => {
    const nodes = ["a", "b", "c", "d", "e", "f"].map((id) => makeNode(id, id, "test"));
    const edges = ["ab", "cb", "cd", "bd", "de"].map((id) => ({
      id,
      fromId: id[0]!,
      toId: id[1]!,
      kind: "related" as const,
      reason: "",
      createdAt: "",
    }));
    const { graph } = buildKnowledgeGraphAnalysis({ nodes, edges });
    const positions = (g: typeof graph) =>
      g.mapNodes((id, { x, y, clusterId, domainIndex }) => [id, x, y, clusterId, domainIndex]);
    const reordered = buildKnowledgeGraphAnalysis({
      nodes: nodes.toReversed(),
      edges: edges.toReversed(),
    });
    expect(positions(reordered.graph)).toEqual(positions(graph));
    expect(
      positions(buildKnowledgeGraphAnalysis({ nodes, edges, layoutSeed: 1 }).graph),
    ).not.toEqual(positions(graph));
    expect(localLayers(graph, "a", 1)).toEqual([["a"], ["b"]]);
    const layers = localLayers(graph, "a", 3);
    expect(layers.map((ids) => ids.toSorted())).toEqual([["a"], ["b"], ["c", "d"], ["e"]]);
    expect(localLayers(graph, "a", 3, "outgoing")).toEqual([["a"], ["b"], ["d"], ["e"]]);
    expect(localLayers(graph, "a", 3, "incoming")).toEqual([["a"]]);
    const size = { width: 520, height: 400 };
    const options = {
      local: localLayout(graph, "a", 2),
      orphans: true,
      nodeSize: 1,
      measure: (s: string) => s.length * 10,
    };
    const view = graphScene(graph, size, options);
    expect(view.links).toHaveLength(3);
    expect(view.links.some((link) => link.from === "c" && link.to === "d")).toBe(false);
    const all = graphScene(graph, size, { ...options, allLinks: true });
    expect(all.links).toHaveLength(4);
    expect(all.points).toEqual(view.points);
    expect(graphScene(graph, { width: size.height, height: size.width }, options).points).toEqual(
      view.points,
    );
    expect(view.points.find((n) => n.id === "a")).toMatchObject({ x: 0, y: 0 });
  });

  it("fits a round overview without stretching the graph to the longer axis", () => {
    const nodes = Array.from({ length: 72 }, (_, i) => makeNode(String(i), String(i), "test"));
    const { graph } = buildKnowledgeGraphAnalysis({
      nodes,
      edges: nodes.slice(0, 50).map(({ id }, i) => ({
        id,
        fromId: id,
        toId: String((i + 1) % 50),
        kind: "related",
        reason: "",
        createdAt: "",
      })),
    });
    for (const orphans of [true, false]) {
      const scene = (width: number, height: number) =>
        graphScene(
          graph,
          { width, height },
          {
            orphans,
            nodeSize: 1,
            local: null,
            measure: (s) => s.length * 8,
          },
        );
      const { points } = scene(1400, 520);
      expect(points).toHaveLength(orphans ? 72 : 50);
      expect(Math.max(...points.map((p) => Math.hypot(p.x, p.y) + p.r))).toBeLessThan(260);
      expect(Math.max(...points.map((p) => Math.abs(p.x)))).toBeGreaterThan(205);
      expect(Math.max(...points.map((p) => Math.abs(p.y)))).toBeGreaterThan(205);
      expect(scene(520, 1400).points).toEqual(points);
    }
  });
});

it("keeps the cursor over the same point at both zoom limits", () => {
  const anchor = { x: 130, y: -25 };
  const camera = { x: 4, y: 15, zoom: 2 };
  for (const ratio of [0.01, 0.8, 1.2, 100]) {
    const next = zoomAt(camera, ratio, anchor);
    expect(next.x + 63 * next.zoom).toBeCloseTo(anchor.x);
    expect(next.y - 20 * next.zoom).toBeCloseTo(anchor.y);
  }
});

it("places the focused label before crowded neighbors, leaving nodes and text clear", () => {
  const points = Array.from({ length: 40 }, (_, i) => ({
    id: String(i),
    x: (i % 8) * 40 - 140,
    y: Math.floor(i / 8) * 42 - 95,
    r: 5,
    degree: i,
  }));
  const labels = graphLabels(
    points,
    { width: 360, height: 260 },
    "18",
    new Set(points.map((n) => n.id)),
    1,
    1,
    (id) => "节点 " + id,
    (s) => s.length * 10,
  );
  expect(labels[0]?.id).toBe("18");
  expect(labels.length).toBeGreaterThan(3);
  for (const [x, y] of [
    [20, 50],
    [110, 0],
    [-110, 0],
  ] as const) {
    const neighbors = graphLabels(
      [
        { id: "topic", x: 0, y: 0, r: 6, degree: 2 },
        { id: "same", x: 0, y: -40, r: 6, degree: 2 },
        { id: "a longer title", x, y, r: 6, degree: 2 },
      ],
      { width: 245, height: 156 },
      "topic",
      new Set(["same", "a longer title"]),
      1,
      1,
      (id) => id,
      (s) => s.length * 9,
    );
    expect(neighbors.map((l) => l.text).toSorted()).toEqual(["a longer title", "same", "topic"]);
    for (const label of neighbors) expect(Math.abs(label.x) + label.halfWidth).toBeLessThan(122.5);
  }
  for (const l of labels) {
    expect(Math.abs(l.x) + l.halfWidth).toBeLessThan(180);
    expect(Math.abs(l.y) + l.halfHeight).toBeLessThan(130);
    expect(
      points.some(
        (p) => Math.abs(l.x - p.x) < p.r + l.halfWidth && Math.abs(l.y - p.y) < p.r + l.halfHeight,
      ),
    ).toBe(false);
    expect(
      labels.some(
        (b) =>
          b !== l &&
          Math.abs(l.x - b.x) < l.halfWidth + b.halfWidth &&
          Math.abs(l.y - b.y) < l.halfHeight + b.halfHeight,
      ),
    ).toBe(false);
  }
});
