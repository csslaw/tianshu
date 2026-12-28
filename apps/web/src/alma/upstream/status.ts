/* Adapted from yetone/alma (MIT) 0638cf75e8b56e1f0549473e4e60572a103a3b91/src/lib/herdr/models.ts */
export type AgentStatus = "blocked" | "working" | "done" | "idle" | "unknown";

const STATUS_RANK: Record<AgentStatus, number> = {
  blocked: 0,
  done: 1,
  working: 2,
  idle: 3,
  unknown: 4,
};

/** Lower sorts first: what needs the user comes before what doesn't. */
export function compareStatus(a: AgentStatus, b: AgentStatus): number {
  return STATUS_RANK[a] - STATUS_RANK[b];
}

export function statusNeedsYou(s: AgentStatus): boolean {
  return s === "blocked" || s === "done";
}
