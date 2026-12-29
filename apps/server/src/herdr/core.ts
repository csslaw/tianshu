// @effect-diagnostics nodeBuiltinImport:off
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";
import {
  HerdrError,
  isHerdrError,
  HerdrTarget,
  type HerdrControlInput,
  type HerdrSnapshot,
  type HerdrSnapshotInput,
  type HerdrTerminal,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { launchChoices, launchParams, managedAgent, type NativeLaunch } from "./native.ts";
import type { NativeChatIndex } from "./nativeChat.ts";
import { nativeReply } from "./nativeReply.ts";

// Generation 1 plain JSON-RPC. Decode only the fields the adapter consumes.
const Hello = Schema.Struct({
  generation: Schema.Literal(1),
  framed: Schema.Literal(false),
  methods: Schema.Array(Schema.String),
  core: Schema.Struct({ id: HerdrTarget.fields.coreId }),
  version: Schema.String.check(Schema.isMaxLength(80)),
});
const optionalString = Schema.optionalKey(Schema.NullOr(Schema.String));
const optionalInt = Schema.optionalKey(Schema.NullOr(Schema.Int));
const Terminal = Schema.Struct({
  address: Schema.String,
  created_ms: HerdrTarget.fields.createdAt,
  finished_ms: optionalInt,
  status_ms: optionalInt,
  exit_code: optionalInt,
  pid: optionalInt,
  turn: optionalInt,
  state: Schema.Literals(["live", "finished"]),
  status: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        state: Schema.String,
        app: optionalString,
        title: optionalString,
      }),
    ),
  ),
  argv: Schema.Array(Schema.String),
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  parent: optionalString,
  name: optionalString,
  title: optionalString,
  cwd: Schema.String,
});
const List = Schema.Struct({
  terminals: Schema.Array(Terminal),
  hidden_finished: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const Output = Schema.Struct({ text: Schema.String, complete: Schema.Boolean });
const Response = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Int,
  error: Schema.optionalKey(Schema.Unknown),
  result: Schema.optionalKey(Schema.Unknown),
});
const localAddress = Schema.is(HerdrTarget.fields.address);
const decodeReply = Schema.decodeSync(Schema.fromJsonString(Response));
const decodeHello = Schema.decodeUnknownSync(Hello);
const decodeList = Schema.decodeUnknownSync(List);
const decodeOutput = Schema.decodeUnknownSync(Output);
const maxReplyBytes = 8 * 1024 * 1024;
const outputLimit = 64 * 1024;

function basename(path: string) {
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? "";
}

function label(text: string) {
  return NodeUtil.stripVTControlCharacters(text)
    .replace(/\p{Cc}|\p{Cf}/gu, " ")
    .trim()
    .slice(0, 160);
}

function status(row: typeof Terminal.Type): HerdrTerminal["status"] {
  if (row.state === "finished") return "finished";
  switch (row.status?.state) {
    case "idle":
    case "working":
    case "blocked":
    case "done":
    case "error":
      return row.status.state;
    default:
      return "unknown";
  }
}

function summarize(row: typeof Terminal.Type, config?: NativeLaunch): HerdrTerminal {
  const agent = managedAgent(config, row);
  const program = label(row.status?.app || basename(row.argv[0] ?? ""));
  return {
    ...(agent ? { native: { agent, parent: localAddress(row.parent) ? row.parent : null } } : {}),
    address: row.address,
    createdAt: row.created_ms,
    title: label(row.status?.title || row.name || row.title || program) || row.address,
    program,
    workspace: label(basename(row.cwd)),
    status: status(row),
    exitCode: row.exit_code ?? null,
    updatedAt: Math.max(row.created_ms, row.status_ms ?? 0, row.finished_ms ?? 0),
  };
}

async function* responses(socket: NodeNet.Socket) {
  let pending: string[] = [];
  let bytes = 0;
  socket.setEncoding("utf8");
  for await (const chunk of socket) {
    if (typeof chunk !== "string") throw new HerdrError({ reason: "incompatible" });
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf("\n", start);
      const part = chunk.slice(start, end < 0 ? undefined : end);
      bytes += Buffer.byteLength(part);
      if (bytes > maxReplyBytes) throw new HerdrError({ reason: "tooLarge" });
      pending.push(part);
      if (end < 0) break;
      yield pending.join("");
      pending = [];
      bytes = 0;
      start = end + 1;
    }
  }
}

type Operation =
  | "terminal.run"
  | "terminal.send"
  | "terminal.keys"
  | "terminal.interrupt"
  | "terminal.kill";
type Request = (
  method: Operation | "terminal.read" | "terminal.list",
  params: Record<string, unknown>,
) => Promise<unknown>;

const Failure = Schema.Struct({ data: Schema.Struct({ kind: Schema.String }) });
const isFailure = Schema.is(Failure);

async function withCore<A>(
  path: string,
  all: boolean,
  signal: AbortSignal,
  use: (hello: typeof Hello.Type, list: typeof List.Type, request: Request) => Promise<A>,
): Promise<A> {
  const socket = NodeNet.createConnection({ path, signal });
  const lines = responses(socket);
  let id = 0;
  let writing = false;
  async function request(
    method: "hello" | "terminal.list" | Parameters<Request>[0],
    params: Record<string, unknown>,
  ) {
    writing = method !== "hello" && method !== "terminal.list" && method !== "terminal.read";
    id += 1;
    socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const next = await lines.next();
    if (next.done) throw new HerdrError({ reason: writing ? "uncertain" : "offline" });
    const reply = decodeReply(next.value);
    if (reply.id !== id) throw new HerdrError({ reason: writing ? "uncertain" : "incompatible" });
    if (reply.error !== undefined) {
      const kind = isFailure(reply.error) ? reply.error.data.kind : null;
      if (kind === "agent_blocked") throw new HerdrError({ reason: "blocked" });
      if (kind === "busy" || kind === "draft") throw new HerdrError({ reason: "busy" });
      throw new HerdrError({ reason: method === "hello" ? "incompatible" : "unavailable" });
    }
    return reply.result;
  }
  try {
    const hello = decodeHello(await request("hello", { generation: 1 }));
    if (!hello.methods.includes("terminal.list") || !hello.methods.includes("terminal.read")) {
      throw new HerdrError({ reason: "incompatible" });
    }
    const list = decodeList(await request("terminal.list", { all }));
    return await use(hello, list, request);
  } catch (cause) {
    if (isHerdrError(cause)) throw cause;
    // Protocol failures may contain raw terminal text, command lines and private host details.
    if (writing) throw new HerdrError({ reason: "uncertain" });
    throw new HerdrError({ reason: Schema.isSchemaError(cause) ? "incompatible" : "offline" });
  } finally {
    socket.destroy();
    await lines.return(undefined);
  }
}

const operations = [
  "terminal.run",
  "terminal.send",
  "terminal.keys",
  "terminal.interrupt",
  "terminal.kill",
] as const;
const supportsControl = (hello: typeof Hello.Type) =>
  operations.every((method) => hello.methods.includes(method));

export function observeCore(
  path: string,
  input: HerdrSnapshotInput,
  signal: AbortSignal,
  config?: NativeLaunch,
  history?: NativeChatIndex,
): Promise<HerdrSnapshot> {
  return withCore(path, input.includeFinished, signal, async (hello, list, request) => {
    const launch = config && supportsControl(hello) ? config : undefined;
    const terminals = list.terminals
      .filter((row) => localAddress(row.address) && (input.includeFinished || row.state === "live"))
      .map((row) => summarize(row, launch));
    const target = input.target;
    let output = null;
    const current =
      target && target.coreId === hello.core.id
        ? terminals.find((t) => t.address === target.address && t.createdAt === target.createdAt)
        : undefined;
    let conversation;
    if (current?.native && launch?.chatProjectId && history && input.conversation && target) {
      const agent = current.native.agent;
      const home = launch.agents.find((a) => a.agent === agent)?.sessionHome;
      const row = list.terminals.find(
        (t) => t.address === target.address && t.created_ms === target.createdAt,
      );
      if (home && row)
        conversation = await history.read(
          {
            target,
            agent,
            home,
            cwd: row.cwd,
            pid: row.pid ?? undefined,
            turn: row.turn ?? 0,
            finished: row.state === "finished",
          },
          input.conversation,
          signal,
        );
    }
    if (
      current &&
      (!input.conversation ||
        input.conversation.screen ||
        current.status === "blocked" ||
        current.status === "error" ||
        current.status === "unknown")
    ) {
      // Requesting scrollback makes Core scroll a live fullscreen TUI to reconstruct its history.
      const lines = current.native && current.status !== "finished" ? 0 : 200;
      const read = decodeOutput(
        await request("terminal.read", { terminal: current.address, lines }),
      );
      const text = NodeUtil.stripVTControlCharacters(read.text);
      output = {
        text: text.slice(-outputLimit).toWellFormed(),
        complete: read.complete && text.length <= outputLimit,
      };
    }
    return {
      coreId: hello.core.id,
      version: hello.version,
      ...(launch ? { launch: launchChoices(launch) } : {}),
      terminals,
      hiddenFinished: list.hidden_finished,
      ...(conversation ? { conversation } : {}),
      output,
    };
  });
}

const decodeTerminal = Schema.decodeUnknownSync(Terminal);
const decodeDelivery = Schema.decodeUnknownSync(Schema.Struct({ turn: Schema.Int }));
const decodeWait = Schema.decodeUnknownSync(
  Schema.Struct({
    turn: Schema.Int,
    wait: Schema.NullOr(
      Schema.Struct({
        terminal: Schema.String,
        ended: Schema.Boolean,
        status: optionalString,
        turn: Schema.Int,
      }),
    ),
  }),
);
const ready = (row: typeof Terminal.Type) =>
  row.status?.state === "done" || row.status?.state === "idle";
const decodeInterrupt = Schema.decodeUnknownSync(Schema.Struct({ outcome: Schema.String }));

export function controlCore(
  path: string,
  input: HerdrControlInput,
  signal: AbortSignal,
  config: NativeLaunch,
  now: () => number,
): Promise<HerdrTarget> {
  return withCore(path, false, signal, async (hello, list, request) => {
    if (!supportsControl(hello)) throw new HerdrError({ reason: "unsupported" });
    const coreId = hello.core.id;
    if (input.coreId !== coreId) throw new HerdrError({ reason: "unavailable" });
    const resolve = (target: HerdrTarget, rows = list.terminals) => {
      const row = rows.find(
        (t) => t.address === target.address && t.created_ms === target.createdAt,
      );
      if (
        target.coreId !== coreId ||
        !localAddress(target.address) ||
        !row ||
        row.state !== "live" ||
        !managedAgent(config, row)
      ) {
        throw new HerdrError({ reason: "unavailable" });
      }
      return row;
    };
    const { action } = input;
    if (action.kind === "start") {
      const parent = action.parent ? resolve(action.parent) : null;
      const params = launchParams(config, action.agent, parent?.address);
      const row = decodeTerminal(await request("terminal.run", params));
      if (
        !localAddress(row.address) ||
        managedAgent(config, row) !== action.agent ||
        (row.parent ?? null) !== (parent?.address ?? null)
      )
        throw new HerdrError({ reason: "uncertain" });
      return { coreId, address: row.address, createdAt: row.created_ms };
    }
    const row = resolve(action.target);
    const terminal = row.address;
    switch (action.kind) {
      case "delegate": {
        const parent = resolve(action.from);
        const agent = managedAgent(config, row);
        const home = config.agents.find((item) => item.agent === agent)?.sessionHome;
        if (
          row.parent !== parent.address ||
          !agent ||
          !home ||
          !row.pid ||
          row.pid < 1 ||
          parent.name
        )
          throw new HerdrError({ reason: "unsupported" });
        if (!ready(row) || !ready(parent)) throw new HerdrError({ reason: "busy" });
        const since = now();
        const sent = decodeWait(
          await request("terminal.send", {
            terminal,
            caller: parent.address,
            text: action.text,
            wait: true,
            timeout: 90,
          }),
        );
        const waited = sent.wait;
        if (
          !waited?.ended ||
          waited.terminal !== terminal ||
          waited.status !== "done" ||
          sent.turn !== (row.turn ?? 0) ||
          waited.turn !== sent.turn + 1
        ) {
          throw new HerdrError({ reason: "held" });
        }
        const answer = await nativeReply(
          {
            agent,
            home,
            pid: row.pid,
            cwd: row.cwd,
            since,
            prompt: '<hc from="' + parent.address + '">' + action.text + "</hc>",
          },
          signal,
        );
        if (!answer) throw new HerdrError({ reason: "held" });
        const latest = decodeList(await request("terminal.list", { all: false })).terminals;
        const recipient = resolve(action.from, latest);
        const source = resolve(action.target, latest);
        if (
          !ready(recipient) ||
          recipient.turn !== parent.turn ||
          recipient.pid !== parent.pid ||
          source.pid !== row.pid ||
          source.turn !== waited.turn ||
          source.status?.state !== "done" ||
          source.parent !== recipient.address
        ) {
          throw new HerdrError({ reason: "held" });
        }
        signal.throwIfAborted();
        decodeDelivery(
          await request("terminal.send", {
            terminal: recipient.address,
            caller: terminal,
            text: answer,
          }),
        );
        return action.from;
      }
      case "send": {
        const from = action.from ? resolve(action.from) : null;
        if (from && from.parent !== terminal && row.parent !== from.address) {
          throw new HerdrError({ reason: "unavailable" });
        }
        if (status(row) === "blocked" || status(row) === "unknown")
          throw new HerdrError({ reason: "blocked" });
        if (status(row) === "working") throw new HerdrError({ reason: "busy" });
        decodeDelivery(
          await request("terminal.send", {
            terminal,
            text: action.text,
            ...(from ? { caller: from.address } : {}),
          }),
        );
        break;
      }
      case "key":
        decodeDelivery(await request("terminal.keys", { terminal, keys: [action.key] }));
        break;
      case "interrupt": {
        const result = decodeInterrupt(
          await request("terminal.interrupt", { terminal, timeout: 4 }),
        );
        if (result.outcome === "still_working") throw new HerdrError({ reason: "busy" });
        break;
      }
      case "end": {
        // Core would otherwise also hang up all live descendants, including external ones.
        if (list.terminals.some((t) => t.parent === terminal && t.state === "live")) {
          throw new HerdrError({ reason: "busy" });
        }
        const ended = decodeTerminal(await request("terminal.kill", { terminal }));
        if (
          ended.state !== "finished" ||
          ended.address !== terminal ||
          ended.created_ms !== row.created_ms
        ) {
          throw new HerdrError({ reason: "uncertain" });
        }
        break;
      }
    }
    return action.target;
  });
}
