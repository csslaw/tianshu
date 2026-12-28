import "~/index.css";
import type { VibeLearningKnowledgeNode } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";

function Graph({ width = 620 }: { readonly width?: number }) {
  const [selection, select] = useState<string | null>(null);
  const nodes: VibeLearningKnowledgeNode[] = ["alpha", "beta", "gamma", "island"].map((id) => ({
    id,
    title: id,
    aliases: id === "alpha" ? ["first"] : id === "beta" ? ["first draft"] : [],
    domain: "docs",
    mastery: "understood",
    createdAt: "",
    updatedAt: "",
    keyPoints: [],
    summary: "",
    pitfalls: [],
    sources: [],
    reviewCount: 0,
  }));
  const edges = ["alpha", "gamma"].map((fromId) => ({
    fromId,
    toId: "beta",
    kind: "related" as const,
    id: fromId,
    reason: "",
    createdAt: "",
  }));
  return (
    <div style={{ width, height: 460 }}>
      <button type="button" onClick={() => select(null)}>
        Close details
      </button>
      <button type="button" onClick={() => select("gamma")}>
        Follow backlink
      </button>
      <KnowledgeGraphCanvas
        selectedNodeId={selection}
        onSelectNode={select}
        nodes={nodes}
        edges={edges}
      />
    </div>
  );
}

it("preserves the global camera through selection and local depth changes, and settles after a drag", async () => {
  await using screen = await render(<Graph />);
  const stage = screen.getByRole("group", { name: "Knowledge Graph" });
  const node = (id: string) =>
    screen.container.querySelector<SVGGElement>(`[data-graph-node="${id}"]`);
  await vi.waitFor(() => expect(node("alpha")).toBeInTheDocument());
  await expect.element(stage).not.toHaveAttribute("data-graph-moving");
  const position = () => node("alpha")!.getAttribute("transform");
  const start = position();
  const neighbor = () => node("beta")!.getAttribute("transform");
  const adjacent = neighbor();
  const isolated = node("island")!.getAttribute("transform");
  await userEvent.dragAndDrop(page.elementLocator(node("alpha")!), stage);
  await vi.waitFor(() => expect(position()).not.toBe(start));
  await vi.waitFor(() => expect(neighbor()).not.toBe(adjacent));
  expect(node("island")!.getAttribute("transform")).toBe(isolated);
  expect(screen.getByRole("button", { name: "Local graph" }).query()).toBeNull();
  await vi.waitFor(() => expect(position()).toBe(start));
  expect(neighbor()).toBe(adjacent);
  await screen.getByRole("button", { name: "Fit graph" }).click();
  await vi.waitFor(() => expect(position()).toBe(start));
  await screen.getByRole("button", { name: "Find a node" }).click();
  await page.getByRole("textbox", { name: "Find a node" }).fill("first");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Local graph" })).toBeVisible();
  await expect.element(screen.getByText("1 neighbors")).toBeVisible();
  const before = position();
  const viewBox = stage.element().getAttribute("viewBox");
  await screen.rerender(<Graph width={736} />);
  await vi.waitFor(() => expect(stage.element().getAttribute("viewBox")).not.toBe(viewBox));
  expect(position()).toBe(before);
  await userEvent.hover(node("beta")!);
  expect(position()).toBe(before);
  await screen.getByRole("button", { name: "Local graph" }).click();
  await vi.waitFor(() => expect(node("gamma")).toBeNull());
  expect(node("beta")).not.toBeNull();
  await screen.getByRole("button", { name: "Link direction" }).click();
  await page.getByRole("button", { name: "Incoming links 0" }).click();
  await vi.waitFor(() => expect(node("beta")).toBeNull());
  expect(node("alpha")).not.toBeNull();
  await page.getByRole("button", { name: "Outgoing links 1" }).click();
  await vi.waitFor(() => expect(node("beta")).not.toBeNull());
  await page.getByRole("button", { name: "Both directions 1" }).click();
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Follow backlink" }).click();
  await vi.waitFor(() => expect(node("alpha")).toBeNull());
  expect(node("gamma")?.getAttribute("transform")).toBe("translate(0 0)");
  await screen.getByRole("button", { name: "Depth 2" }).click();
  await vi.waitFor(() => expect(node("alpha")).not.toBeNull());
  await expect.element(screen.getByText("3 nodes · 2 connections")).toBeVisible();
  expect(node("island")).toBeNull();
  await screen.getByRole("button", { name: "Global graph" }).click();
  await vi.waitFor(() => expect(position()).toBe(before));
  expect(node("island")).not.toBeNull();
  await screen.getByRole("button", { name: "Graph settings" }).click();
  await page.getByRole("switch", { name: "Isolated nodes (1)" }).click();
  await vi.waitFor(() => expect(node("island")).toBeNull());
  await userEvent.keyboard("{Escape}");
  await stage.click({ position: { x: 10, y: 10 } });
  await expect.element(screen.getByRole("button", { name: "Local graph" })).not.toBeInTheDocument();
});

it.each([true, false])(
  "holds a dragged node still until cancellation (reduced motion %s)",
  async (reduced) => {
    const media = window.matchMedia.bind(window);
    using _motion = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) =>
        media(query === "(prefers-reduced-motion: reduce)" ? (reduced ? "all" : "not all") : query),
      );
    await using screen = await render(<Graph />);
    const stage = screen.getByRole("group", { name: "Knowledge Graph" });
    const node = (id: string) =>
      screen.container.querySelector<SVGGElement>(`[data-graph-node="${id}"]`)!;
    await vi.waitFor(() => expect(node("alpha")).toBeInTheDocument());
    await expect.element(stage).not.toHaveAttribute("data-graph-moving");
    const x = (id: string) => node(id).transform.baseVal.getItem(0).matrix.e;
    const start = x("alpha");
    const neighbor = x("beta");
    const svg = stage.element();
    using _capture = vi.spyOn(svg, "setPointerCapture").mockImplementation(() => {});
    const pointer = { pointerId: 9, bubbles: true, clientY: 80 };
    node("alpha").dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: 75 }));
    svg.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: 155 }));
    await vi.waitFor(() => expect(x("alpha")).toBeCloseTo(start + 80));
    await expect.element(stage).not.toHaveAttribute("data-graph-moving");
    expect(x("alpha")).toBeCloseTo(start + 80);
    const label = (id: string) => svg.querySelector(`[data-graph-label="${id}"]`);
    if (reduced) {
      expect(x("beta")).toBe(neighbor);
      const a = label("alpha")!.getBoundingClientRect();
      const b = label("beta")!.getBoundingClientRect();
      svg.dispatchEvent(
        new PointerEvent("pointermove", {
          ...pointer,
          clientX: 155 + b.left - a.left,
          clientY: 80 + b.top - a.top,
        }),
      );
      await vi.waitFor(() => expect(label("beta") === null).toBe(true));
      expect(label("alpha")).toBeInTheDocument();
    } else {
      expect(x("beta")).toBeGreaterThan(neighbor);
    }
    svg.dispatchEvent(new PointerEvent("pointercancel", pointer));
    await vi.waitFor(() => expect(x("alpha")).toBe(start));
    expect(x("beta")).toBe(neighbor);
    expect(label("beta")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Local graph" }).query()).toBeNull();
  },
);

it("navigates from a label to a different component and keeps the local view reversible", async () => {
  await using screen = await render(<Graph />);
  const label = () => screen.container.querySelectorAll("svg[role=group] text");
  await vi.waitFor(() => expect(label()).toHaveLength(4));
  await userEvent.click(Array.from(label()).find((text) => text.textContent === "alpha")!);
  await screen.getByRole("button", { name: "Local graph" }).click();
  await screen.getByRole("button", { name: "Find a node" }).click();
  await page.getByRole("textbox", { name: "Find a node" }).fill("is");
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await vi.waitFor(() => {
    expect(screen.container.querySelectorAll("[data-graph-node]")).toHaveLength(1);
    expect(label()[0]?.textContent).toBe("island");
  });
  await screen.getByRole("button", { name: "Close details" }).click();
  await screen.getByRole("button", { name: "Global graph" }).click();
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll("[data-graph-node]")).toHaveLength(4),
  );
});
