import type { HerdrConversation, HerdrTerminal } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { NativeDrafts } from "./nativeDrafts";
import {
  appendOlder,
  groupChats,
  initialReport,
  operationSlots,
  sessionKey,
  sessionTarget,
  shouldSendFirst,
} from "./nativeChat.logic";

const target = { coreId: "core.a", address: "t2", createdAt: 12 };
const from = { ...target, address: "t1" };

it("binds a reusable address to its original Core and creation time", () => {
  expect(sessionTarget(sessionKey(target))).toEqual(target);
  for (const name of ["t2", "t1.0.", "t8.4.local/t1", "t9.000.a", "t5.9007199254740992.core"])
    expect(sessionTarget(name)).toBeNull();
  expect(sessionKey({ ...target, createdAt: 40 })).not.toBe(sessionKey(target));
});

it("never auto-submits an edited message, a resumed conversation or a CLI prompt", () => {
  expect(shouldSendFirst("unknown", "first", "first")).toBe("wait");
  expect(shouldSendFirst("working", "first", "first")).toBe("wait");
  expect(shouldSendFirst("working", "first", "first", true)).toBe("cancel");
  expect(shouldSendFirst("idle", "first", "first", true)).toBe("cancel");
  expect(shouldSendFirst("idle", "first", "first")).toBe("send");
  expect(shouldSendFirst("idle", "first edited", "first")).toBe("cancel");
  for (const phase of ["blocked", "done", "error", "finished"] as const)
    expect(shouldSendFirst(phase, "first", "first")).toBe("cancel");
});

it("reserves both sides of a handoff while unrelated chats remain independent", () => {
  const locked = operationSlots({ kind: "delegate", target, from, text: "test" }, true);
  expect(locked).toEqual([sessionKey(target), sessionKey(from)]);
  expect(operationSlots({ kind: "send", target: from, from: null, text: "check" }, true)).toEqual([
    sessionKey(from),
  ]);
  expect(locked).not.toContain(sessionKey({ ...target, address: "t3" }));
  expect(operationSlots({ kind: "start", agent: "codex", parent: null }, true)).toEqual(["new"]);
  expect(operationSlots({ kind: "key", target, key: "up" }, false)).toEqual(["terminal"]);
});

it("keeps each family together when a child starts after other parents", () => {
  const row = (address: string, parent: string | null): HerdrTerminal => ({
    address,
    createdAt: 12,
    program: "cli",
    title: "test",
    workspace: "studio",
    status: "done",
    updatedAt: 16,
    exitCode: null,
    native: { agent: "claude", parent },
  });
  const list = [
    row("t1", null),
    row("t2", null),
    row("t3", "t1"),
    row("t4", "t3"),
    row("t5", "missing"),
    row("t6", "t6"),
  ];
  expect(groupChats(list).map((row) => row.address)).toEqual(["t1", "t3", "t4", "t2", "t5", "t6"]);
});

it("merges earlier messages without mixing independent files or prefilling an earlier answer", () => {
  const page = (revision: string, offsets: number[]): HerdrConversation => ({
    revision,
    before: null,
    messages: offsets.map((offset) => ({
      role: "assistant",
      text: "message " + offset,
      offset,
      time: 1,
    })),
  });
  const now = page("one:20", [10, 15]);
  expect(appendOlder(now, page("one:11", [2, 10])).messages?.map((m) => m.offset)).toEqual([
    2, 10, 15,
  ]);
  expect(appendOlder(now, page("two:22", [3]))).toBe(now);
  const advanced = { ...page("one:34", [25, 31]), before: 25 };
  expect(appendOlder(advanced, now)).toBe(advanced);
  const expanded = appendOlder(now, page("one:10", [2]));
  const updated = { ...page("one:25", [15, 22]), before: 15 };
  expect(appendOlder(updated, expanded).messages?.map((item) => item.offset)).toEqual([
    2, 10, 15, 22,
  ]);
  expect(initialReport(now.messages)).toBe("message 15");
  expect(
    initialReport([...(now.messages ?? []), { role: "user", text: "next", time: 1, offset: 16 }]),
  ).toBe("");
  expect(initialReport([{ role: "assistant", text: "a".repeat(16385), time: 1, offset: 16 }])).toBe(
    "",
  );
});

it("recovers only text drafts for the same environment, original chat and intended recipient", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, v: string) => values.set(key, v),
      removeItem: (key: string) => values.delete(key),
    },
  });
  try {
    const first = new NativeDrafts();
    const key = "one/" + sessionKey(target) + "/";
    first.set(key + "opening", "never auto-submit");
    first.set(key + "direct", "edit");
    first.set(key + "report", "send back later");
    first.set(key + "delegate", "read once");
    const cold = new NativeDrafts();
    expect(cold.get(key + "opening")).toBeUndefined();
    expect(cold.get("two/" + sessionKey(target) + "/report")).toBeUndefined();
    expect(cold.get("one/" + sessionKey(from) + "/delegate")).toBeUndefined();
    expect(cold.get(key + "direct")).toBe("edit");
    expect(cold.get(key + "report")).toBe("send back later");
    expect(cold.get(key + "delegate")).toBe("read once");
    cold.delete(key + "direct");
    expect(new NativeDrafts().get(key + "direct")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
