import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const ACTIVE_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

/** Claude can reuse resumed agent ids. Active agents supersede outcomes; settled agents must start after notification. */
export function subagentResumedSince(
  agent: Pick<OrchestrationV2Subagent, "status" | "startedAt">,
  notifiedAt: string,
): boolean {
  if (ACTIVE_SUBAGENT_STATUSES.has(agent.status)) return true;
  if (agent.startedAt === null) return false;
  const notifiedAtMillis = Date.parse(notifiedAt);
  return (
    !Number.isNaN(notifiedAtMillis) && DateTime.toEpochMillis(agent.startedAt) > notifiedAtMillis
  );
}

interface ModelSwitchSide {
  readonly slug: string;
  /** The picker's display name, or null when the provider catalog does not list the slug. */
  readonly name: string | null;
}

function slugRouteAndModel(slug: string): { readonly route: string; readonly model: string } {
  const cut = Math.max(slug.lastIndexOf("/"), slug.lastIndexOf("\\"));
  const model = slug.slice(cut + 1).trim();
  return model === "" ? { route: "", model: slug } : { route: slug.slice(0, cut), model };
}

/**
 * Names for the two ends of a model switch divider. A model the catalog lacks drops its routing
 * prefix ("route/model" reads as "model"); when that leaves both ends alike, each keeps its route.
 */
export function modelSwitchModelLabels(
  from: ModelSwitchSide,
  to: ModelSwitchSide,
): readonly [string, string] {
  const fromParts = slugRouteAndModel(from.slug);
  const toParts = slugRouteAndModel(to.slug);
  const fromName = from.name ?? fromParts.model;
  const toName = to.name ?? toParts.model;
  if (fromName !== toName || from.slug === to.slug) return [fromName, toName];
  const withRoute = (name: string, route: string) => (route === "" ? name : `${name} (${route})`);
  return [withRoute(fromName, fromParts.route), withRoute(toName, toParts.route)];
}
