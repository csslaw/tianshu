// @effect-diagnostics nodeBuiltinImport:off
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";
import {
  HerdrError,
  isHerdrError,
  HerdrTarget,
  type HerdrSnapshot,
  type HerdrSnapshotInput,
  type HerdrTerminal,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

// Generation 1 plain JSON-RPC. Decode only the fields the observer consumes.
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

function summarize(row: typeof Terminal.Type): HerdrTerminal {
  const program = label(row.status?.app || basename(row.argv[0] ?? ""));
  return {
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

export async function observeCore(
  path: string,
  input: HerdrSnapshotInput,
  signal: AbortSignal,
): Promise<HerdrSnapshot> {
  const socket = NodeNet.createConnection({ path, signal });
  const lines = responses(socket);
  let id = 0;
  async function request(
    method: "hello" | "terminal.list" | "terminal.read",
    params: Record<string, unknown>,
  ) {
    id += 1;
    socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const next = await lines.next();
    if (next.done) throw new HerdrError({ reason: "offline" });
    const reply = decodeReply(next.value);
    if (reply.id !== id) throw new HerdrError({ reason: "incompatible" });
    if (reply.error !== undefined)
      throw new HerdrError({ reason: method === "hello" ? "incompatible" : "unavailable" });
    return reply.result;
  }
  try {
    const hello = decodeHello(await request("hello", { generation: 1 }));
    if (!hello.methods.includes("terminal.list") || !hello.methods.includes("terminal.read")) {
      throw new HerdrError({ reason: "incompatible" });
    }
    const list = decodeList(await request("terminal.list", { all: input.includeFinished }));
    const terminals = list.terminals
      .filter((row) => localAddress(row.address) && (input.includeFinished || row.state === "live"))
      .map(summarize);
    const target = input.target;
    let output = null;
    if (
      target &&
      target.coreId === hello.core.id &&
      terminals.some((t) => t.address === target.address && t.createdAt === target.createdAt)
    ) {
      const read = decodeOutput(
        await request("terminal.read", { terminal: target.address, lines: 200 }),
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
      terminals,
      hiddenFinished: list.hidden_finished,
      output,
    };
  } catch (cause) {
    if (isHerdrError(cause)) throw cause;
    // Protocol failures may contain raw terminal text, command lines and private host details.
    throw new HerdrError({ reason: Schema.isSchemaError(cause) ? "incompatible" : "offline" });
  } finally {
    socket.destroy();
    await lines.return(undefined);
  }
}
