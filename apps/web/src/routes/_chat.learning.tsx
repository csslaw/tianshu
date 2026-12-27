import { createFileRoute } from "@tanstack/react-router";

import { LearningHubPage } from "../components/vibe-learning/LearningHubPage";

export interface LearningRouteSearch {
  readonly node?: string;
  readonly view?: "graph" | "domains" | "health" | "memory";
}

export const Route = createFileRoute("/_chat/learning")({
  validateSearch: ({ node, view }: Record<string, unknown>): LearningRouteSearch => ({
    ...(view === "graph" || view === "domains" || view === "health" || view === "memory"
      ? { view }
      : {}),
    ...(typeof node === "string" && node.trim() && view !== "memory" ? { node: node.trim() } : {}),
  }),
  component: LearningHubPage,
});
