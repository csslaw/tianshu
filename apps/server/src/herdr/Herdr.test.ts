// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import { expect, it } from "@effect/vitest";
import { HerdrControlInput, HerdrSnapshotInput } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Herdr from "./Herdr.ts";
import { observeCore } from "./core.ts";
import { NativeChatIndex } from "./nativeChat.ts";
import { discoverNativeAgents, resolveDesktopSocket, startDesktopCore } from "./desktopCore.ts";
import { launchChoices, launchParams, nativeLaunch } from "./native.ts";

const acceptsControl = Schema.is(HerdrControlInput);
const decodeControl = Schema.decodeUnknownSync(HerdrControlInput);
const target = { coreId: "fixture", address: "t7", createdAt: 100 };
const terminal = {
  address: "t7",
  created_ms: 100,
  cwd: "/private/folder/Workspace",
  argv: ["/bin/sh", "private argument"],
  labels: { key: "private label" },
  state: "live",
  status: { state: "blocked", app: "shell", title: "Check output" },
};
const hello = {
  generation: 1,
  framed: false,
  version: "0.1.23",
  core: { id: "fixture" },
  methods: ["terminal.list", "terminal.read"],
};

function withCore(
  platform: NodeJS.Platform,
  reply: (method: string, params: Record<string, unknown>) => unknown,
) {
  const name = `ts-${NodeCrypto.randomUUID().slice(0, 10)}`;
  const path = platform === "win32" ? `\\\\.\\pipe\\${name}` : NodePath.join(NodeOS.tmpdir(), name);
  const methods: string[] = [];
  const server = NodeNet.createServer((client) => {
    const lines = NodeReadline.createInterface({ input: client });
    lines.on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      methods.push(method);
      const body = JSON.stringify({ jsonrpc: "2.0", id, result: reply(method, params) });
      client.write(body.slice(0, 10));
      client.write(body.slice(10) + "\n");
    });
  });
  return Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ path: string; methods: string[] }>((resolve, reject) => {
          server.once("error", reject);
          server.listen(path, () => resolve({ path, methods }));
        }),
    ),
    () => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
}

function observer(path: string, env: NodeJS.ProcessEnv = {}) {
  return Effect.service(Herdr.Herdr).pipe(
    Effect.provide(Herdr.layer),
    Effect.provideService(HostProcess.Environment, { HC_SOCKET: path, ...env }),
  );
}

it.live(
  "observes a local terminal only after selection, without exposing the full process or following a reused address",
  () =>
    Effect.gen(function* () {
      const core = yield* withCore(yield* HostProcess.Platform, (method, params) => {
        if (method === "hello") return hello;
        if (method === "terminal.read") expect(params).toEqual({ terminal: "t7", lines: 200 });
        if (method === "terminal.list")
          return {
            terminals: [
              terminal,
              { ...terminal, address: "machine/t7" },
              { ...terminal, address: "t8", state: "finished", exit_code: 1 },
            ],
            hidden_finished: 0,
          };
        return { text: "\u001b[31mReady ✓\u001b[0m", complete: true };
      });
      const api = yield* observer(core.path);
      for (const selected of [
        null,
        { ...target, createdAt: 90 },
        { ...target, coreId: "different" },
      ]) {
        const snapshot = yield* api.snapshot({ target: selected, includeFinished: false });
        expect(snapshot.output).toBeNull();
        expect(snapshot.terminals).toEqual([
          {
            address: "t7",
            createdAt: 100,
            title: "Check output",
            program: "shell",
            workspace: "Workspace",
            status: "blocked",
            exitCode: null,
            updatedAt: 100,
          },
        ]);
        expect(JSON.stringify(snapshot)).not.toContain("private");
      }
      expect(core.methods).not.toContain("terminal.read");
      const selected = yield* api.snapshot({ target, includeFinished: true });
      expect(selected.output).toEqual({ text: "Ready ✓", complete: true });
      expect(selected.terminals[1]).toMatchObject({ status: "finished", exitCode: 1 });
      expect(core.methods.slice(-3)).toEqual(["hello", "terminal.list", "terminal.read"]);
    }).pipe(Effect.scoped),
);

it.live(
  "rejects an incompatible protocol before reading any terminal, and recovers on a new connection",
  () =>
    Effect.gen(function* () {
      let generation = 2;
      const core = yield* withCore(yield* HostProcess.Platform, (method) =>
        method === "hello" ? { ...hello, generation } : { terminals: [], hidden_finished: 0 },
      );
      const api = yield* observer(core.path);
      const input = { target, includeFinished: true };
      expect(yield* api.snapshot(input).pipe(Effect.flip)).toMatchObject({
        reason: "incompatible",
      });
      expect(core.methods).toEqual(["hello"]);
      generation = 1;
      expect(yield* api.snapshot(input)).toMatchObject({ terminals: [], output: null });
    }).pipe(Effect.scoped),
);

it("refuses remote terminal addresses or free-form names at the contract", () => {
  const accepts = Schema.is(HerdrSnapshotInput);
  for (const address of ["machine/t7", "--all", "terminal name", "t2\n", ""]) {
    expect(accepts({ target: { ...target, address }, includeFinished: true })).toBe(false);
  }
});

it.live("returns a safe offline state when the optional Core has not started", () =>
  Effect.gen(function* () {
    const missing = NodeCrypto.randomUUID();
    const api = yield* observer(
      (yield* HostProcess.Platform) === "win32"
        ? `\\\\.\\pipe\\${missing}`
        : NodePath.join(NodeOS.tmpdir(), missing),
    );
    const result = yield* api.snapshot({ target: null, includeFinished: false }).pipe(Effect.flip);
    expect(result.reason).toBe("offline");
    expect(JSON.stringify(result)).not.toContain(missing);
  }),
);

it.live("keeps a bounded recent excerpt when an output line is very long", () =>
  Effect.gen(function* () {
    const core = yield* withCore(yield* HostProcess.Platform, (method) => {
      if (method === "hello") return hello;
      if (method === "terminal.list") return { terminals: [terminal], hidden_finished: 0 };
      return { text: "old first line\n" + "💡".repeat(40_000) + "\nnew", complete: true };
    });
    const api = yield* observer(core.path);
    const { output } = yield* api.snapshot({ target, includeFinished: false });
    expect(output?.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(output?.text.endsWith("\nnew")).toBe(true);
    expect(output?.text.isWellFormed()).toBe(true);
    expect(output?.complete).toBe(false);
  }).pipe(Effect.scoped),
);

it("restricts the native control protocol to two agents, plain messages and named keys", () => {
  const accepts = (action: unknown) => acceptsControl({ coreId: "fixture", action });
  expect(accepts({ kind: "start", agent: "/bin/sh", parent: null })).toBe(false);
  expect(accepts({ kind: "key", target, key: "ctrl+c" })).toBe(false);
  expect(accepts({ kind: "resume", target })).toBe(true);
  expect(accepts({ kind: "resume", target: { ...target, address: "../projects" } })).toBe(false);
  const file = {
    type: "file",
    id: "pending-id",
    name: "取书单.pdf",
    mimeType: "application/pdf",
    sizeBytes: 4,
  };
  const withFile = { kind: "send", from: null, target, text: "核对", attachments: [file] };
  expect(accepts(withFile)).toBe(true);
  expect(accepts({ ...withFile, attachments: [{ ...file, sizeBytes: -1 }] })).toBe(false);
  expect(accepts({ ...withFile, attachments: [{ ...file, type: "path" }] })).toBe(false);
  expect(accepts({ kind: "send", from: null, target, text: "请核对\nA + B" })).toBe(true);
  for (const text of ["", "\n  ", "\r", "\t", "\u001b[201~", "x\u0000", "a".repeat(16385)]) {
    expect(accepts({ kind: "send", from: null, target, text })).toBe(false);
  }
});

const ops = [
  "terminal.run",
  "terminal.send",
  "terminal.keys",
  "terminal.interrupt",
  "terminal.kill",
];
const env = {
  TIANSHU_HERDR_OWNER: "isolated",
  TIANSHU_HERDR_WORKSPACE: terminal.cwd,
  TIANSHU_HERDR_CLAUDE: "/guarded/claude-magpie",
  TIANSHU_HERDR_CODEX: "/guarded/codex",
  TIANSHU_HERDR_CODEX_MODEL: "luna",
};

it.live(
  "requires opt-in, confirms agent ownership and relationship on the current Core, and never sends over a permission prompt",
  () =>
    Effect.gen(function* () {
      const parent = {
        ...terminal,
        labels: { tianshu: "isolated", agent: "claude" },
        argv: [env.TIANSHU_HERDR_CLAUDE, "--permission-mode", "default"],
        status: { state: "idle" },
      };
      const child = { ...parent, address: "t8", parent: "t7" };
      const rows = [
        parent,
        child,
        { ...parent, address: "t9", labels: terminal.labels },
        { ...parent, address: "t10", argv: terminal.argv },
        { ...parent, address: "t11", status: { state: "blocked" } },
        { ...parent, address: "t12", cwd: "/other" },
        { ...parent, address: "t13" },
        { ...parent, address: "t14", status: { state: "unknown" } },
        { ...parent, address: "t15", status: { state: "working" } },
      ];
      const sent: unknown[] = [];
      const views: unknown[] = [];
      const core = yield* withCore(yield* HostProcess.Platform, (method, params) => {
        if (method === "hello") return { ...hello, methods: [...hello.methods, ...ops] };
        if (method === "terminal.list") return { terminals: rows, hidden_finished: 0 };
        if (method === "terminal.read") {
          views.push(params);
          return { text: "Current screen", complete: true };
        }
        sent.push(params);
        return { turn: 1 };
      });
      const readOnly = yield* observer(core.path);
      const apply = (action: HerdrControlInput["action"]) => ({ coreId: "fixture", action });
      expect(
        yield* readOnly
          .control(apply({ kind: "start", agent: "codex", parent: null }))
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "unsupported" });
      expect(core.methods).toEqual([]);
      const api = yield* observer(core.path, env);
      const view = yield* api.snapshot({ target, includeFinished: false });
      expect(views).toEqual([{ terminal: "t7", lines: 0 }]);
      expect(view.launch?.agents.map((a) => a.launcher)).toEqual(["claude-magpie", "codex"]);
      expect(view.terminals[1]?.native).toEqual({ agent: "claude", parent: "t7" });
      expect(view.terminals[2]?.native).toBeUndefined();
      expect(JSON.stringify(view)).not.toMatch(/guarded|isolated|private/);
      expect(view.launch?.chatProjectId).toBeUndefined();
      const chat = yield* observer(core.path, { ...env, TIANSHU_HERDR_CHAT_PROJECT_ID: "demo" });
      const page = (address: string, screen = false, createdAt = target.createdAt) =>
        chat.snapshot({
          target: { ...target, address, createdAt },
          includeFinished: true,
          conversation: { screen },
        });
      const idle = yield* page("t7");
      expect(idle.launch?.chatProjectId).toBe("demo");
      expect(idle.launch?.chatRootHash).toEqual(expect.any(Number));
      expect(JSON.stringify(idle)).not.toMatch(/guarded|isolated|private/);
      expect(idle.output).toBeNull();
      expect((yield* page("t7", true, 99)).output).toBeNull();
      expect(views).toHaveLength(1);
      expect((yield* page("t11")).output?.text).toBe("Current screen");
      expect((yield* page("t7", true)).output?.text).toBe("Current screen");
      const send = (address: string, from: typeof target | null = null) =>
        api.control(apply({ kind: "send", target: { ...target, address }, from, text: "review" }));
      for (const address of ["t9", "t10", "t12", "machine/t7"]) {
        expect((yield* send(address).pipe(Effect.flip)).reason).toBe("unavailable");
      }
      expect((yield* send("t11").pipe(Effect.flip)).reason).toBe("blocked");
      expect((yield* send("t14").pipe(Effect.flip)).reason).toBe("blocked");
      expect((yield* send("t15").pipe(Effect.flip)).reason).toBe("busy");
      expect((yield* send("t13", target).pipe(Effect.flip)).reason).toBe("unavailable");
      expect((yield* send("t8", { ...target, createdAt: 99 }).pipe(Effect.flip)).reason).toBe(
        "unavailable",
      );
      expect((yield* api.control(apply({ kind: "end", target })).pipe(Effect.flip)).reason).toBe(
        "busy",
      );
      for (const stale of [
        { ...target, createdAt: 99 },
        { ...target, coreId: "other" },
      ]) {
        yield* api.control(apply({ kind: "key", target: stale, key: "enter" })).pipe(Effect.flip);
        yield* api
          .control(apply({ kind: "start", agent: "codex", parent: stale }))
          .pipe(Effect.flip);
      }
      yield* api
        .control({ coreId: "other", action: { kind: "start", agent: "codex", parent: null } })
        .pipe(Effect.flip);
      expect(sent).toEqual([]);
      yield* send("t8", target);
      yield* send("t7", { ...target, address: "t8" });
      expect(sent).toEqual([
        { terminal: "t8", caller: "t7", text: "review" },
        { terminal: "t7", caller: "t8", text: "review" },
      ]);
    }).pipe(Effect.scoped),
);

it.live(
  "pins the executable and workspace and strips any client-supplied arguments and flags",
  () =>
    Effect.gen(function* () {
      const core = yield* withCore(yield* HostProcess.Platform, (method, params) => {
        if (method === "hello") return { ...hello, methods: [...hello.methods, ...ops] };
        if (method === "terminal.list") return { terminals: [], hidden_finished: 0 };
        expect(params).toMatchObject({
          cwd: terminal.cwd,
          argv: [
            env.TIANSHU_HERDR_CODEX,
            "--no-daemon",
            "--sandbox",
            "workspace-write",
            "--ask-for-approval",
            "on-request",
            "--model",
            "luna",
          ],
          labels: { tianshu: "isolated", agent: "codex" },
          no_parent: true,
          no_notify: true,
        });
        expect(params).not.toHaveProperty("line");
        expect(params).not.toHaveProperty("env");
        return { ...terminal, ...params };
      });
      const agent = yield* observer(core.path, env);
      const input = decodeControl({
        coreId: "fixture",
        action: {
          kind: "start",
          agent: "codex",
          parent: null,
          argv: ["/bin/sh"],
          line: "bad",
          env: { HOME: "/wrong" },
          cwd: "/wrong",
        },
      });
      expect(yield* agent.control(input)).toEqual(target);
      expect(core.methods).toEqual(["hello", "terminal.list", "terminal.run"]);
    }).pipe(Effect.scoped),
);

it.live("never auto-forwards an unverified, timed out or mismatched child turn", () =>
  Effect.gen(function* () {
    const parent = {
      ...terminal,
      pid: 12,
      turn: 3,
      labels: { tianshu: "isolated", agent: "claude" },
      argv: [env.TIANSHU_HERDR_CLAUDE, "--permission-mode", "default"],
      status: { state: "idle" },
    };
    const child = { ...parent, address: "t8", pid: 14, parent: "t7" };
    const sent: unknown[] = [];
    const done = { ended: true, status: "done", terminal: "t8", turn: 4 };
    const waits = [
      { ...done, ended: false },
      { ...done, status: "blocked" },
      { ...done, terminal: "t7" },
      { ...done, turn: 5 },
      null,
    ];
    const core = yield* withCore(yield* HostProcess.Platform, (method, params) => {
      if (method === "hello") return { ...hello, methods: [...hello.methods, ...ops] };
      if (method === "terminal.list") return { terminals: [parent, child], hidden_finished: 0 };
      sent.push(params);
      return { turn: 3, wait: waits[sent.length - 1] };
    });
    const api = yield* observer(core.path, { ...env, TIANSHU_HERDR_CLAUDE_HOME: "/gated" });
    const input = decodeControl({
      coreId: "fixture",
      action: {
        kind: "delegate",
        from: target,
        target: { ...target, address: "t8" },
        text: "check",
      },
    });
    for (const _ of waits) {
      expect((yield* api.control(input).pipe(Effect.flip)).reason).toBe("held");
    }
    expect(sent).toEqual(
      waits.map(() => ({ terminal: "t8", caller: "t7", text: "check", wait: true, timeout: 90 })),
    );
  }).pipe(Effect.scoped),
);

it.live(
  "auto-starts managed Core without desktop.json, persists owner, and recovers after stop",
  () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const tmp = NodeFS.realpathSync(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ts-hc-auto-")),
      );
      try {
        const stateDir = NodePath.join(tmp, "state");
        const home = NodePath.join(tmp, "home");
        const fakeBin = NodePath.join(tmp, "fake-hc");
        NodeFS.mkdirSync(home, { recursive: true });
        NodeFS.writeFileSync(
          fakeBin,
          `#!${process.execPath}
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const socketPath = process.env.HC_SOCKET;
const pidFile = socketPath + ".pid";
const cmd = process.argv[3];
if (cmd === "start") {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  try { fs.unlinkSync(socketPath); } catch {}
  const server = net.createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        const result = msg.method === "hello"
          ? { generation: 1, framed: false, version: "0.1.23", core: { id: "auto" }, methods: ["terminal.list", "terminal.read"] }
          : { terminals: [], hidden_finished: 0 };
        c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
      }
    });
  });
  server.listen(socketPath, () => {
    fs.writeFileSync(pidFile, String(process.pid));
    if (process.send) process.send("ready");
  });
  const cp = require("node:child_process");
  if (!process.env.__FAKE_DAEMON) {
    server.close();
    const child = cp.spawn(process.execPath, [__filename, "server", "start"], {
      env: { ...process.env, __FAKE_DAEMON: "1" },
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    child.on("message", () => { child.disconnect(); child.unref(); process.exit(0); });
  }
} else if (cmd === "stop") {
  try { process.kill(Number(fs.readFileSync(pidFile, "utf8"))); } catch {}
  try { fs.unlinkSync(pidFile); } catch {}
  try { fs.unlinkSync(socketPath); } catch {}
}
`,
          { mode: 0o755 },
        );
        const uid = process.getuid?.();
        const managed = yield* Effect.promise(() =>
          startDesktopCore({
            stateDir,
            attachments: NodePath.join(stateDir, "attachments"),
            home,
            platform: NodePath.sep === "\\" ? "win32" : "darwin",
            uid,
            user: "tester",
            env: { PATH: "", TIANSHU_HERDR_CORE_BINARY: fakeBin },
          }),
        );
        expect(managed).toBeDefined();
        try {
          const ownerFile = NodePath.join(stateDir, "herdr", "owner");
          expect(NodeFS.existsSync(ownerFile)).toBe(true);
          const owner = NodeFS.readFileSync(ownerFile, "utf8").trim();
          expect(owner.length).toBeGreaterThanOrEqual(12);
          const snap = yield* Effect.promise(() =>
            observeCore(
              managed!.socket,
              { target: null, includeFinished: false },
              AbortSignal.timeout(3000),
            ),
          );
          expect(snap.coreId).toBe("auto");
          expect(snap.terminals).toEqual([]);
          // Simulate Core stopping and verify ensureRunning recovers.
          yield* Effect.promise(() => managed!.close());
          expect(NodeFS.existsSync(managed!.socket)).toBe(false);
          yield* Effect.promise(() => managed!.ensureRunning());
          expect(NodeFS.existsSync(managed!.socket)).toBe(true);
        } finally {
          yield* Effect.promise(() => managed!.close());
        }
        // Deep state paths stay under Unix socket sun_path limits.
        const deep = resolveDesktopSocket("/" + "a".repeat(120), "owner-1234567890", "darwin");
        expect(Buffer.byteLength(deep.socket)).toBeLessThan(104);
        expect(
          Buffer.byteLength(NodePath.join(deep.runtimeDir, "herdr-core", "tianshu.sock")),
        ).toBeLessThan(104);
        // Auto-discovery reads enabled provider instances cleanly.
        const fakeClaude = NodePath.join(tmp, "claude-magpie");
        NodeFS.writeFileSync(fakeClaude, "#!/bin/sh\n", { mode: 0o755 });
        const found = discoverNativeAgents(
          home,
          { PATH: "" },
          NodePath.sep === "\\" ? "win32" : "darwin",
          {
            providerInstances: {
              claudeAgent: {
                driver: "claudeAgent" as never,
                enabled: true,
                config: { binaryPath: fakeClaude, homePath: NodePath.join(home, ".claude-custom") },
              },
            },
          } as never,
        );
        expect(found.claude).toEqual({
          program: fakeClaude,
          sessions: NodePath.join(home, ".claude-custom"),
        });
      } finally {
        NodeFS.rmSync(tmp, { recursive: true, force: true });
      }
    }),
);

it("discovers all Alma-supported Herdr CLIs and applies per-agent launch and resume flags", () => {
  const tmp = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ts-hc-all-")));
  try {
    const home = NodePath.join(tmp, "home");
    const makeBin = (rel: string) => {
      const full = NodePath.join(home, rel);
      NodeFS.mkdirSync(NodePath.dirname(full), { recursive: true });
      NodeFS.writeFileSync(full, "#!/bin/sh\n", { mode: 0o755 });
      return full;
    };
    const bins = {
      claude: makeBin(".local/bin/claude"),
      codex: makeBin(".local/bin/codex"),
      agy: makeBin(".local/bin/agy"),
      grok: makeBin(".grok/bin/grok"),
      opencode: makeBin(".opencode/bin/opencode"),
      pi: makeBin(".local/bin/pi"),
      omp: makeBin(".bun/bin/omp"),
      amp: makeBin(".amp/bin/amp"),
      devin: makeBin(".devin/bin/devin"),
      hermes: makeBin(".hermes/bin/hermes"),
    };
    const found = discoverNativeAgents(home, { PATH: "" }, "darwin");
    for (const [kind, bin] of Object.entries(bins)) {
      expect(found[kind as keyof typeof found]?.program).toBe(bin);
    }
    const envAll: NodeJS.ProcessEnv = {
      HC_SOCKET: NodePath.join(tmp, "core.sock"),
      TIANSHU_HERDR_OWNER: "owner-test-1234",
      TIANSHU_HERDR_WORKSPACE: tmp,
    };
    for (const [kind, spec] of Object.entries(found)) {
      const prefix = "TIANSHU_HERDR_" + kind.toUpperCase();
      envAll[prefix] = spec.program;
      envAll[prefix + "_HOME"] = spec.sessions;
    }
    envAll.TIANSHU_HERDR_AGY_MODEL = "gemini-test";
    envAll.TIANSHU_HERDR_AMP_MODEL = "ignored";
    const launch = nativeLaunch(envAll)!;
    const choices = launchChoices(launch);
    expect(choices.agents.map((a) => a.agent)).toEqual([
      "claude",
      "codex",
      "agy",
      "grok",
      "opencode",
      "pi",
      "omp",
      "amp",
      "devin",
      "hermes",
    ]);
    const byAgent = new Map(choices.agents.map((a) => [a.agent, a]));
    expect(byAgent.get("agy")).toMatchObject({ hasTranscript: true, canRelay: true });
    expect(byAgent.get("grok")).toMatchObject({ hasTranscript: true, canRelay: true });
    expect(byAgent.get("opencode")).toMatchObject({ hasTranscript: true, canRelay: false });
    expect(byAgent.get("amp")).toMatchObject({ hasTranscript: false, canRelay: false });
    expect(launchParams(launch, "claude", undefined).argv).toEqual([
      bins.claude,
      "--permission-mode",
      "default",
    ]);
    expect(launchParams(launch, "grok", undefined).argv).toEqual([
      bins.grok,
      "--permission-mode",
      "default",
    ]);
    expect(launchParams(launch, "agy", undefined).argv).toEqual([
      bins.agy,
      "--model",
      "gemini-test",
    ]);
    expect(launchParams(launch, "amp", undefined).argv).toEqual([bins.amp]);
    expect(launchParams(launch, "pi", undefined, undefined, "sess-1234").argv).toEqual([
      bins.pi,
      "--session",
      "sess-1234",
    ]);
    expect(launchParams(launch, "opencode", undefined, undefined, "ses_1234").argv).toEqual([
      bins.opencode,
      "--session",
      "ses_1234",
    ]);
    expect(launchParams(launch, "amp", undefined, undefined, "thread-1").argv).toEqual([
      bins.amp,
      "threads",
      "continue",
      "thread-1",
    ]);
    expect(() => launchParams(launch, "hermes", undefined, undefined, "sess-1234")).toThrow();
    expect(
      launchParams(launch, "claude", undefined, undefined, undefined, {
        model: "claude-opus-5-6",
        effort: "high",
        permissionMode: "bypass",
      }).argv,
    ).toEqual([
      bins.claude,
      "--dangerously-skip-permissions",
      "--model",
      "claude-opus-5-6",
      "--effort",
      "high",
    ]);
    expect(
      launchParams(launch, "codex", undefined, undefined, undefined, {
        model: "gpt-6.3-astra",
        effort: "xhigh",
        permissionMode: "bypass",
      }).argv,
    ).toEqual([
      bins.codex,
      "--no-daemon",
      "--dangerously-bypass-approvals-and-sandbox",
      "--model",
      "gpt-6.3-astra",
      "-c",
      "model_reasoning_effort=xhigh",
    ]);
    expect(
      launchParams(launch, "grok", undefined, undefined, undefined, {
        model: "grok-4.7",
        effort: "high",
        permissionMode: "bypass",
      }).argv,
    ).toEqual([bins.grok, "--always-approve", "--model", "grok-4.7", "--reasoning-effort", "high"]);
    expect(
      launchParams(launch, "pi", undefined, undefined, undefined, {
        model: "auto/deepseek-v4.1-flash",
        effort: "medium",
        permissionMode: "bypass",
      }).argv,
    ).toEqual([
      bins.pi,
      "--approve",
      "--model",
      "auto/deepseek-v4.1-flash",
      "--thinking",
      "medium",
    ]);
    expect(() =>
      launchParams(launch, "claude", undefined, undefined, undefined, {
        model: "--evil",
      }),
    ).toThrow();
    expect(() =>
      launchParams(launch, "opencode", undefined, undefined, undefined, {
        effort: "high",
      }),
    ).toThrow();
  } finally {
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  }
});

it.live(
  "aggregates saved native chats across projects without creating empty archive folders and reads cross-project history",
  () =>
    Effect.gen(function* () {
      const tmp = NodeFS.realpathSync(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ts-hc-multi-")),
      );
      try {
        const makeProject = (name: string, projectId: string) => {
          const cwd = NodePath.join(tmp, name);
          const home = NodePath.join(tmp, `${name}-claude`);
          const bin = NodePath.join(tmp, `${name}-bin`);
          NodeFS.mkdirSync(cwd, { recursive: true });
          NodeFS.mkdirSync(home, { recursive: true });
          NodeFS.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
          return { cwd, home, bin, projectId };
        };
        const projA = makeProject("alpha", "proj-a");
        const projB = makeProject("beta", "proj-b");
        const projC = makeProject("gamma", "proj-c");
        const historyDir = NodePath.join(tmp, "history");
        NodeFS.mkdirSync(historyDir, { mode: 0o700 });
        const socketPath = NodePath.join(tmp, "core.sock");
        const mkLaunch = (p: typeof projA) =>
          nativeLaunch({
            HC_SOCKET: socketPath,
            TIANSHU_HERDR_OWNER: `owner-${p.projectId}`,
            TIANSHU_HERDR_CHAT_PROJECT_ID: p.projectId,
            TIANSHU_HERDR_WORKSPACE: p.cwd,
            TIANSHU_HERDR_HISTORY_DIR: historyDir,
            TIANSHU_HERDR_CLAUDE: p.bin,
            TIANSHU_HERDR_CLAUDE_HOME: p.home,
          })!;
        const launchA = mkLaunch(projA);
        const launchB = mkLaunch(projB);
        const launchC = mkLaunch(projC);

        const targetA = { coreId: "fixture", address: "t1", createdAt: 100 };
        const targetB = { coreId: "fixture", address: "t2", createdAt: 200 };
        const sessionUuidA = "11111111-1111-4111-8111-111111111111";
        const sessionUuidB = "22222222-2222-4222-8222-222222222222";
        launchA.archive!.started(sessionUuidA, "claude", targetA, null);
        launchA.archive!.update(targetA, { title: "Alpha chat" });

        const transcriptDirB = NodePath.join(
          projB.home,
          "projects",
          projB.cwd.replace(/[^A-Za-z0-9]/g, "-"),
        );
        NodeFS.mkdirSync(transcriptDirB, { recursive: true });
        const transcriptPathB = NodePath.join(transcriptDirB, `${sessionUuidB}.jsonl`);
        NodeFS.writeFileSync(
          transcriptPathB,
          JSON.stringify({
            type: "user",
            cwd: projB.cwd,
            timestamp: "1970-01-01T00:00:00.250Z",
            message: { role: "user", content: "Hello from beta" },
          }) + "\n",
        );
        launchB.archive!.started(sessionUuidB, "claude", targetB, null);
        launchB.archive!.update(targetB, { title: "Beta chat" });
        launchB.archive!.pin(targetB, transcriptPathB, NodeFS.lstatSync(transcriptPathB));

        const fullHello = {
          ...hello,
          methods: [
            "terminal.list",
            "terminal.read",
            "terminal.run",
            "terminal.send",
            "terminal.keys",
            "terminal.interrupt",
            "terminal.kill",
          ],
        };
        const core = yield* withCore(yield* HostProcess.Platform, (method) => {
          if (method === "hello") return fullHello;
          if (method === "terminal.list") return { terminals: [], hidden_finished: 0 };
          return { text: "", complete: true };
        });

        const index = new NativeChatIndex();
        const snap = yield* Effect.promise(() =>
          observeCore(
            core.path,
            { target: null, chat: true, includeFinished: true },
            AbortSignal.timeout(3000),
            launchA,
            index,
            undefined,
            [launchA, launchB, launchC],
          ),
        );
        expect(
          snap.terminals.map((t) => [
            t.address,
            t.workspace,
            t.native?.projectId,
            t.native?.caption,
          ]),
        ).toEqual([
          ["t1", "alpha", "proj-a", "Alpha chat"],
          ["t2", "beta", "proj-b", "Beta chat"],
        ]);
        expect(
          NodeFS.readdirSync(historyDir).filter((name) => name.startsWith("v2-")),
        ).toHaveLength(2);

        const crossRead = yield* Effect.promise(() =>
          observeCore(
            core.path,
            {
              target: targetB,
              chat: true,
              includeFinished: true,
              conversation: { screen: false },
            },
            AbortSignal.timeout(3000),
            launchA,
            index,
            undefined,
            [launchA, launchB, launchC],
          ),
        );
        expect(crossRead.conversation?.messages?.map((m) => m.text)).toEqual(["Hello from beta"]);
      } finally {
        NodeFS.rmSync(tmp, { recursive: true, force: true });
      }
    }).pipe(Effect.scoped),
);
