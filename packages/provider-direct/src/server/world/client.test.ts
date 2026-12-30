// @effect-diagnostics nodeBuiltinImport:off -- Temp fixtures for desktop binary resolution tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import { worldClient } from "./client.ts";
import { workbench, sessionKey } from "./account.ts";
import { conversationPlan } from "./access.ts";
import { desktopController, desktopFiles, hubAddresses } from "./desktop.ts";
import { type DirectEvent } from "../client.ts";
import { fields, type Fields } from "../value.ts";
import { type WorldCall, type WorldRequest } from "./ipc.ts";

const account = "guest";
const machine = "studio";
const generation = "2025-03-01T01:00:00Z";
const identity = { hub: "hub-1", account, generation, grant: "grant-1", assisted: true };
const selection = { hub: "test", account, machine };
const recipient = { id: "conversation", machine, host: { agent: "claude" }, born_as: [identity] };
const agents = {
  machines: [
    {
      kind: "answered",
      reply: {
        machine,
        agents: [
          {
            agent: "claude",
            workbench: true,
            integration: { kind: "known", value: "in" },
            home: { found: "default" },
            models: {
              kind: "known",
              value: [
                { model: "small", is_default: true, reasoning_efforts: [{ effort: "medium" }] },
              ],
            },
          },
        ],
      },
    },
  ],
};
const signal = new AbortController().signal;
const message = {
  id: "user-message",
  selection: { instanceId: ProviderInstanceId.make("remote"), model: "small" },
  text: "test",
  files: [],
};
const timeline = (items: Fields[]) =>
  items.map((event, i) => ({ place: { item: "item-" + i }, event }));
const turn = [
  { event: "heard", turn: "turn-1", text: "test", delivery: "receipt" },
  { event: "finished", turn: "turn-1", item: { id: "answer", kind: "message", text: "answer" } },
  { event: "turn_ended", turn: "turn-1", end: { how: "completed", last_message: "answer" } },
];

function fixture() {
  const hub = {
    hub: "hub-1",
    name: "test",
    logins: [account],
    link: { kind: "online" },
    accounts: [{ name: account, opened: generation, locked: false }],
    members: [{ name: machine, online: true, logins: ["owner"] }],
    assists: [{ machine, account, agent: "claude", grants: ["grant-1"] }],
  };
  const world = {
    here: "local",
    accounts: { hubs: [hub] },
    who: {
      machines: [
        {
          kind: "answered",
          reply: {
            residents: [
              { about: recipient, now: { title: "Allowed" } },
              {
                about: { ...recipient, id: "other-login", home: "/other" },
                now: { title: "Different remote Claude login" },
              },
              {
                about: {
                  ...recipient,
                  id: "owner",
                  born_as: [{ ...identity, account: "owner", assisted: false }],
                },
                now: { title: "Private" },
              },
              {
                about: {
                  ...recipient,
                  id: "expired",
                  born_as: [{ ...identity, grant: "old-grant" }],
                },
                now: { title: "Expired" },
              },
            ],
          },
        },
      ],
    },
  };
  const calls: WorldRequest[] = [];
  const invoke: WorldCall = async (q, s, body) => {
    s.throwIfAborted();
    calls.push(q);
    switch (q.call) {
      case "world_now":
        return world;
      case "agents":
        return agents;
      case "skill_files":
        return { result: { skills: [{ name: "allowed" }, { name: "../outside" }] } };
      case "upload":
        return {
          reply: "uploaded",
          conversation: { resident: recipient.id },
          id: "file",
          size: body?.length,
          ...fields(q.file),
        };
      case "open":
        return {
          reply: "opened",
          resident: { machine, resident: recipient.id },
          landed: { kind: "sent" },
        };
      case "talk":
        return { reply: "spoken", to: { resident: recipient.id }, delivery: "receipt" };
      case "control":
        return { controlled: { model: "small", effort: "medium" } };
      case "plan_read":
        return { result: { result: "page", page: { body: { markdown: "ok" } } } };
      case "plan_write":
        return { result: { result: "conflict" } };
      case "watch":
        return {};
      case "timeline": {
        const op = fields(q.request);
        if (op.do === "page")
          return { kind: "page", through: 3, revision: 3, events: timeline(turn) };
        if (op.do === "changes")
          return {
            kind: "changes",
            through: 6,
            revision: 6,
            changes: timeline(turn).map((e, i) => ({
              change: "is",
              event: { ...e, place: { item: "new-" + i } },
            })),
          };
      }
    }
    throw new Error("Unexpected native call");
  };
  const options = { home: "/", selection, call: invoke };
  const id = sessionKey(workbench(world, agents, selection), recipient.id);
  return { hub, world, calls, options, client: worldClient(options), id };
}
describe("remote native client", () => {
  it("isolates account generations, grants, model and skill visibility on every operation", async () => {
    const { hub, calls, client, id, options } = fixture();
    const listed = await client.list("/", signal);
    expect(calls.find((q) => q.call === "agents")).toMatchObject({
      machine: "studio.test",
      at_once: true,
    });
    expect(listed.map((s) => s.title)).toEqual(["Allowed"]);
    expect(listed[0]?.sessionId).toBe(id);
    expect((await client.catalog(signal)).skills?.map((s) => s.name)).toEqual(["allowed"]);
    expect(calls.find((c) => c.call === "skill_files")).toMatchObject({ account, hub: "test" });
    expect(await client.usage?.(signal)).toBeUndefined();
    expect(calls.some((c) => c.call === "agent_logins")).toBe(false);
    await expect(client.history("other-login@studio", "/", signal)).rejects.toMatchObject({
      reason: "missing",
    });
    await expect(client.history("owner@studio", "/", signal)).rejects.toMatchObject({
      reason: "missing",
    });
    expect(await client.history(id, "/", signal)).toMatchObject([
      { role: "user", text: "test" },
      { role: "assistant", text: "answer" },
    ]);
    expect(
      await conversationPlan(options, id, signal, { markdown: "new", expected: 3 }),
    ).toMatchObject({ result: { result: "conflict" } });
    expect(calls.at(-1)).toMatchObject({
      call: "plan_write",
      owner: "conversation",
      hub: "test",
      account,
      machine,
      expected: 3,
    });
    hub.accounts[0]!.opened = "2026-01-01T00:00:00Z";
    await expect(client.history(id, "/", signal)).rejects.toMatchObject({ reason: "unauthorized" });
    hub.assists.length = 0;
    await expect(
      client.run({ sessionId: id, cwd: "/", signal, message, emit: () => {} }),
    ).rejects.toMatchObject({ reason: "account" });
    expect(calls.some((c) => c.call === "talk" || c.call === "open")).toBe(false);
  });
  it("merges a host transcript with its delivery across pages without collapsing real repeats", async () => {
    const { options, id } = fixture();
    const heard = {
      event: "heard",
      text: "same",
      from: { kind: "user" },
      turn: "one",
      delivery: "first",
      at: "2026-01-01T12:00:00.174Z",
    };
    const native = {
      event: "heard",
      text: "same",
      message: { id: "host-message" },
      at: "2026-01-01T12:00:00.000Z",
    };
    const entries = timeline([
      native,
      heard,
      { ...heard, turn: "two", delivery: "second" },
      { ...native, text: "terminal only", message: { id: "terminal-input" } },
      { ...native, message: { id: "earlier" } },
      { ...heard, turn: "three", delivery: "third", at: "2026-01-01T12:05:00.000Z" },
    ]);
    const client = worldClient({
      ...options,
      call: async (q, ...rest) => {
        if (q.call !== "timeline") return options.call(q, ...rest);
        const latest = fields(fields(q.request).from).from === "latest";
        return {
          kind: "page",
          through: entries.length,
          revision: entries.length,
          ...(latest ? { older: { item: "item-1" } } : {}),
          events: latest ? entries.slice(1) : entries.slice(0, 1),
        };
      },
    });
    expect(await client.history(id, "/", signal)).toMatchObject([
      { id: "item-1", role: "user", text: "same" },
      { id: "item-2", role: "user", text: "same" },
      { id: "item-3", role: "user", text: "terminal only" },
      { id: "item-4", role: "user", text: "same" },
      { id: "item-5", role: "user", text: "same" },
    ]);
  });
  it("routes a single native decision and a typed answer to the original session, rechecking the grant", async () => {
    const { options, hub, id } = fixture();
    const prompt = Promise.withResolvers<string>();
    const follow = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<void>();
    const request = ["claude", "session", "1791133200000", "permission"];
    const form = [...request.slice(0, -1), "form"];
    const check = {
      event: "changed",
      turn: "turn-1",
      change: {
        kind: "request",
        id: request,
        request: "classic.PermissionRequest",
        params: { tool_name: "Bash", tool_input: { command: "pwd" } },
      },
    };
    const question = {
      event: "changed",
      turn: "turn-1",
      change: {
        kind: "request",
        id: form,
        request: "Elicitation",
        params: {
          message: "Choose",
          mode: "form",
          requested_schema: {
            type: "object",
            properties: { city: { type: "string" }, visits: { type: "integer" } },
            required: ["city", "visits"],
          },
        },
      },
    };
    const receipts: WorldRequest[] = [];
    let through = 3;
    const client = worldClient({
      ...options,
      call: async (q, ...rest) => {
        if (q.call === "control" && fields(q.control).do === "answer") {
          receipts.push(q);
          return { controlled: { kind: "done" } };
        }
        if (q.call !== "timeline" || fields(q.request).do !== "changes")
          return options.call(q, ...rest);
        const first = through === 3;
        if (!first) await finish.promise;
        const items = first ? [turn[0]!, check, check, question] : turn.slice(1);
        return {
          kind: "changes",
          changes: items.map((event) => ({
            change: "is",
            event: { place: { item: "n-" + through++ }, event },
          })),
          through,
          revision: through,
        };
      },
    });
    expect(client.answer).toBeDefined();
    const events: DirectEvent[] = [];
    const running = client.run({
      cwd: "/",
      message,
      sessionId: id,
      signal,
      emit: (e) => {
        events.push(e);
        if (e.kind === "approval") prompt.resolve(e.id);
        if (e.kind === "question") follow.resolve(e.id);
      },
    });
    try {
      const ask = await prompt.promise;
      const response = await follow.promise;
      expect(events.filter((e) => e.kind === "approval")).toMatchObject([
        { title: "Bash", description: expect.stringContaining("pwd") },
      ]);
      expect(receipts).toEqual([]);
      await expect(client.answer!(ask, "acceptAlways", undefined, signal)).rejects.toMatchObject({
        reason: "request",
      });
      const grant = hub.assists.pop()!;
      await expect(client.answer!(ask, "accept", undefined, signal)).rejects.toMatchObject({
        reason: "account",
      });
      expect(receipts).toEqual([]);
      hub.assists.push(grant);
      await client.answer!(ask, "decline", undefined, signal);
      await expect(client.answer!(ask, "accept", undefined, signal)).rejects.toMatchObject({
        reason: "missing",
      });
      await expect(
        client.answer!(response, undefined, { city: "Shenzhen", visits: "two" }, signal),
      ).rejects.toMatchObject({ reason: "request" });
      await client.answer!(response, undefined, { city: "Shenzhen", visits: "2" }, signal);
      expect(receipts).toMatchObject([
        {
          resident: "conversation",
          control: { do: "answer", request, answer: { decision: { behavior: "deny" } } },
        },
        {
          resident: "conversation",
          control: {
            do: "answer",
            request: form,
            answer: { action: "accept", content: { city: "Shenzhen", visits: 2 } },
          },
        },
      ]);
    } finally {
      finish.resolve();
      await running;
    }
  });
  it("verifies a multi-file draft, resumes on a new client and keeps the same remote session", async () => {
    const { options, client, calls, id } = fixture();
    const events: DirectEvent[] = [];
    const file = { name: "sample.txt", mime: "text/plain", bytes: new TextEncoder().encode("t") };
    await client.run({
      message: { ...message, files: [file, file] },
      cwd: "/",
      signal,
      emit: (e) => events.push(e),
    });
    expect(
      calls.filter((q) => q.call === "upload").map((q) => fields(q.target).target),
    ).toMatchObject([{ kind: "new" }, { kind: "draft", resident: "conversation" }]);
    expect(calls.find((q) => q.call === "open")).toMatchObject({
      agent: "claude",
      node: "studio.test",
      account: { hub: "hub-1", account },
      model: "small",
    });
    expect(events[0]).toEqual({ kind: "bound", id });
    const restarted = worldClient(options);
    await restarted.run({ sessionId: id, cwd: "/", message, signal, emit: (e) => events.push(e) });
    expect(calls.filter((q) => q.call === "open")).toHaveLength(1);
    expect(calls.filter((q) => q.call === "talk")).toMatchObject([
      { to: recipient.id, machine: "studio.test" },
    ]);
    expect(events.filter((e) => e.kind === "assistant")).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ kind: "end", status: "completed" });
  });
  it("does not surface a queued continuation after the owner revokes access", async () => {
    for (const revoked of [false, true]) {
      const { client, hub } = fixture();
      await client.run({ cwd: "/", message, signal, emit: () => {} });
      if (revoked) hub.assists.length = 0;
      const result = client.next?.(signal);
      if (revoked) await expect(result).rejects.toMatchObject({ reason: "account" });
      else expect(await result).toContainEqual(expect.objectContaining({ kind: "assistant" }));
    }
  });
  it("never sends a prompt after an attachment receipt mismatch", async () => {
    const { options, calls } = fixture();
    const client = worldClient({
      ...options,
      call: async (...args) => {
        const result = await options.call(...args);
        return args[0].call === "upload" ? { ...result, sha256: "wrong" } : result;
      },
    });
    await expect(
      client.run({
        cwd: "/",
        message: {
          ...message,
          files: [{ name: "f", mime: "text/plain", bytes: Uint8Array.of(1) }],
        },
        signal,
        emit: () => {},
      }),
    ).rejects.toMatchObject({ reason: "attachment" });
    expect(calls.some((c) => c.call === "open" || c.call === "talk")).toBe(false);
  });
  it("keeps the node socket within Darwin's byte limit without sharing profiles", () => {
    const app = {
      homeDirectory: "/not-installed",
      stateDir: "/not-installed/" + "项目".repeat(11),
      resourcesPath: "/not-installed",
      platform: "darwin" as const,
      isPackaged: true,
    };
    const { root } = desktopFiles(app, {});
    expect(Buffer.byteLength(root + "/world/node.sock")).toBeLessThan(104);
    expect(root.startsWith(app.stateDir + "/")).toBe(true);
    const primary = { ...app, stateDir: app.stateDir + "/profile-01" };
    const secondary = { ...app, stateDir: app.stateDir + "/profile-02" };
    const compact = desktopFiles(primary, {}).root;
    expect(Buffer.byteLength(compact + "/world/node.sock")).toBeLessThan(104);
    expect(compact).not.toBe(desktopFiles(secondary, {}).root);
    expect(desktopFiles(secondary, { FASTCTX_HOME: "/owned" }).root).toBe("/owned");
  });
  it("logs in without sharing the local computer and returns only selected account metadata", async () => {
    const { world, hub } = fixture();
    hub.logins.length = 0;
    const app = {
      homeDirectory: "/not-installed",
      stateDir: "/not-installed",
      resourcesPath: "/not-installed",
      platform: "darwin" as const,
      isPackaged: true,
    };
    const wire: WorldCall = async (q) => {
      if (q.call === "login") {
        expect(q.register).toBe(false);
        hub.logins.push(account);
        return { reply: "logged_in", hub: hub.name, account };
      }
      if (q.call === "account") hub.logins.length = 0;
      return world;
    };
    const control = desktopController(app, {}, wire);
    try {
      const first = await control.request({
        action: "login",
        address: "127.0.0.1",
        account,
        password: "transient-value",
      });
      expect(first.accounts).toEqual([{ account, hub: "test", machines: [machine], online: true }]);
      expect(JSON.stringify(first)).not.toContain("transient-value");
      expect(
        (await control.request({ action: "logout", hub: hub.name, account })).accounts,
      ).toEqual([]);
      expect(await hubAddresses("127.0.0.1：7443， [::1]:8000 127.0.0.1")).toEqual([
        "127.0.0.1:7443",
        "[::1]:8000",
      ]);
    } finally {
      control.close();
    }
  });

  it("discovers dev-mode remote client binaries from override, .fastctx/bin, or .local/bin", () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-files-"));
    try {
      const home = NodePath.join(tmp, "home");
      const overrideBin = NodePath.join(tmp, "custom", "fastctx");
      const localBin = NodePath.join(home, ".local", "bin", "fastctx");
      const installedBin = NodePath.join(home, ".fastctx", "bin", "fastctx");
      for (const file of [overrideBin, localBin]) {
        NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
        NodeFS.writeFileSync(file, "");
      }
      const app = {
        homeDirectory: home,
        resourcesPath: NodePath.join(tmp, "resources"),
        stateDir: NodePath.join(tmp, "state"),
        isPackaged: false,
        platform: "darwin" as const,
      };
      expect(desktopFiles(app, { TIANSHU_WORKBENCH_BINARY: overrideBin }).exe).toBe(overrideBin);
      expect(desktopFiles(app, {}).exe).toBe(localBin);
      NodeFS.mkdirSync(NodePath.dirname(installedBin), { recursive: true });
      NodeFS.writeFileSync(installedBin, "");
      expect(desktopFiles(app, {}).exe).toBe(installedBin);
      expect(desktopFiles({ ...app, isPackaged: true }, {}).exe).toBe(
        NodePath.join(app.resourcesPath, "native-workbench", "fastctx"),
      );
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });
  it("forwards turn_ended failure reason from remote timeline", async () => {
    const { options, id } = fixture();
    const client = worldClient({
      ...options,
      call: async (q, ...rest) => {
        if (q.call === "timeline" && fields(q.request).do === "changes") {
          return {
            kind: "changes",
            through: 5,
            revision: 5,
            changes: [
              {
                change: "is",
                event: {
                  place: { item: "fail-1" },
                  event: { event: "heard", turn: "turn-1", text: "test", delivery: "receipt" },
                },
              },
              {
                change: "is",
                event: {
                  place: { item: "fail-2" },
                  event: {
                    event: "turn_ended",
                    turn: "turn-1",
                    end: { how: "failed", error: { message: "remote boom" } },
                  },
                },
              },
            ],
          };
        }
        return options.call(q, ...rest);
      },
    });
    const events: DirectEvent[] = [];
    await client.run({ cwd: "/", sessionId: id, message, signal, emit: (e) => events.push(e) });
    expect(events.at(-1)).toEqual({ kind: "end", status: "failed", reason: "remote boom" });
  });
});
