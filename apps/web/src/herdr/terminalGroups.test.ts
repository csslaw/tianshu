import type { HerdrTerminal } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { terminalGroups } from "./terminalGroups";

it("prioritizes decisions by status and recency and keeps finished sessions separate", () => {
  const terminal = (
    status: HerdrTerminal["status"],
    id: number,
    workspace = "studio",
  ): HerdrTerminal => ({
    address: "t" + id,
    createdAt: 1,
    updatedAt: id,
    workspace,
    program: "shell",
    title: "Test",
    status,
    exitCode: status === "finished" ? 0 : null,
  });
  const rows = [
    terminal("done", 8),
    terminal("error", 3),
    terminal("finished", 6),
    terminal("unknown", 2),
    terminal("idle", 1),
    terminal("blocked", 4),
    terminal("working", 7),
    terminal("done", 5, "elsewhere"),
  ];
  const visible = terminalGroups(rows, "studio");
  expect(visible.attention.map((t) => t.address)).toEqual(["t4", "t3", "t8"]);
  expect(visible.settled.map((t) => t.address)).toEqual(["t1", "t2"]);
  expect(visible.working.map((t) => t.address)).toEqual(["t7"]);
  expect(visible.finished.map((t) => t.address)).toEqual(["t6"]);
  expect(terminalGroups(rows, null).attention.map((t) => t.address)).toEqual([
    "t4",
    "t3",
    "t8",
    "t5",
  ]);
});
