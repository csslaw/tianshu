import type { HerdrTerminal } from "@t3tools/contracts";
import { compareStatus, statusNeedsYou, type AgentStatus } from "../alma/upstream/status";

function rank(terminal: HerdrTerminal): AgentStatus {
  if (terminal.status === "error") return "blocked";
  if (terminal.status === "finished") return "unknown";
  return terminal.status;
}

export function terminalGroups(terminals: readonly HerdrTerminal[], workspace: string | null) {
  const rows = terminals.filter((row) => !workspace || workspace === row.workspace);
  rows.sort(
    (a, b) =>
      compareStatus(rank(a), rank(b)) ||
      b.updatedAt - a.updatedAt ||
      a.address.localeCompare(b.address),
  );
  const groups: {
    attention: HerdrTerminal[];
    working: HerdrTerminal[];
    settled: HerdrTerminal[];
    finished: HerdrTerminal[];
  } = { attention: [], working: [], settled: [], finished: [] };
  for (const row of rows) {
    if (row.status === "finished") groups.finished.push(row);
    else if (statusNeedsYou(rank(row))) groups.attention.push(row);
    else if (row.status === "working") groups.working.push(row);
    else groups.settled.push(row);
  }
  return groups;
}
