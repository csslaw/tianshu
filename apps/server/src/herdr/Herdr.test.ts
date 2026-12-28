// @effect-diagnostics nodeBuiltinImport:off
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import { expect, it } from "@effect/vitest";
import { HerdrSnapshotInput } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Herdr from "./Herdr.ts";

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

function withCore(platform: NodeJS.Platform, reply: (method: string) => unknown) {
  const name = `ts-${NodeCrypto.randomUUID().slice(0, 10)}`;
  const path = platform === "win32" ? `\\\\.\\pipe\\${name}` : NodePath.join(NodeOS.tmpdir(), name);
  const methods: string[] = [];
  const server = NodeNet.createServer((client) => {
    const lines = NodeReadline.createInterface({ input: client });
    lines.on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      methods.push(method);
      const body = JSON.stringify({ jsonrpc: "2.0", id, result: reply(method) });
      client.write(body.slice(0, 10));
      client.write(body.slice(10) + "\n");
      if (method === "terminal.read") expect(params).toEqual({ terminal: "t7", lines: 200 });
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

function observer(path: string) {
  return Effect.service(Herdr.Herdr).pipe(
    Effect.provide(Herdr.layer),
    Effect.provideService(HostProcess.Environment, { HC_SOCKET: path }),
  );
}

it.live(
  "observes a local terminal only after selection, without exposing the full process or following a reused address",
  () =>
    Effect.gen(function* () {
      const core = yield* withCore(yield* HostProcess.Platform, (method) => {
        if (method === "hello") return hello;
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
