// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";
import {
  HerdrError,
  isHerdrError,
  HerdrTarget,
  type HerdrAgent,
  type HerdrControlInput,
  type HerdrSnapshot,
  type HerdrSnapshotInput,
  type HerdrStartOptions,
  type HerdrTerminal,
  type ProjectId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  extractManagedOptions,
  hasTranscriptAgent,
  launchChoices,
  launchParams,
  managedAgent,
  type LaunchAgentExtras,
  type NativeLaunch,
} from "./native.ts";
import type { NativeChatIndex } from "./nativeChat.ts";
import { nativeReply, transcript } from "./nativeReply.ts";
import { findOpencodeSession } from "./opencodeChat.ts";
import { sameRun, type NativeArchive } from "./archive.ts";
import { prepareNativeFiles } from "./nativeFiles.ts";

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
  reason: optionalString,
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

type Row = typeof Terminal.Type;
const handle = (coreId: string, row: Row) => ({
  coreId,
  address: row.address,
  createdAt: row.created_ms,
});

function savedFor(config: NativeLaunch | undefined, coreId: string, row: Row) {
  const id = row.labels?.tianshu_chat;
  return id ? config?.archive?.all(coreId).get(id) : undefined;
}

function owner(config: NativeLaunch | undefined, coreId: string, row: Row) {
  if (!config?.archive) return managedAgent(config, row);
  const saved = savedFor(config, coreId, row);
  if (!saved || !sameRun(saved.latest, handle(coreId, row))) return;
  const session = sameRun(saved.origin, saved.latest) ? undefined : saved.log?.id;
  const agent = managedAgent(config, row, session, saved.options);
  return agent === saved.agent ? agent : undefined;
}

function summarize(row: Row, coreId: string, config?: NativeLaunch): HerdrTerminal {
  const agent = owner(config, coreId, row);
  const program = label(row.status?.app || basename(row.argv[0] ?? ""));
  const entry = agent ? config?.agents.find((a) => a.agent === agent) : undefined;
  const saved = agent ? savedFor(config, coreId, row) : undefined;
  const opts =
    saved?.options ??
    (entry
      ? extractManagedOptions(
          entry,
          row.argv,
          saved && !sameRun(saved.origin, saved.latest) ? saved.log?.id : undefined,
        )
      : undefined);
  return {
    ...(agent
      ? {
          native: {
            agent,
            parent: localAddress(row.parent) ? row.parent : null,
            ...(config?.chatProjectId ? { projectId: config.chatProjectId as ProjectId } : {}),
            ...(opts?.model ? { model: opts.model } : {}),
            ...(opts?.effort ? { effort: opts.effort } : {}),
            ...(opts?.permissionMode ? { permissionMode: opts.permissionMode } : {}),
          },
        }
      : {}),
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
  method: Operation | "terminal.read" | "terminal.list" | "terminal.get",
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
    writing =
      method !== "hello" &&
      method !== "terminal.list" &&
      method !== "terminal.read" &&
      method !== "terminal.get";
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

function chatView(
  rows: HerdrTerminal[],
  launches: readonly NativeLaunch[],
  focusedLaunch: NativeLaunch | undefined,
  coreId: string,
  target: HerdrTarget | null,
) {
  const active = new Set(
    rows.filter((row) => row.native && row.status !== "finished").map((r) => r.address),
  );
  const byAddress = new Map(rows.map((r) => [r.address, r]));
  const seenOrigins = new Set<string>();
  const result: HerdrTerminal[] = [];
  for (const entry of launches) {
    const archive = entry.archive;
    if (!archive) continue;
    const all = entry === focusedLaunch ? archive.all(coreId) : archive.allExisting(coreId);
    for (const saved of all.values()) {
      const originKey = `${saved.origin.coreId}:${saved.origin.address}:${saved.origin.createdAt}`;
      if (seenOrigins.has(originKey)) continue;
      const current = byAddress.get(saved.latest.address);
      if (current && (!current.native || current.createdAt !== saved.latest.createdAt)) continue;
      seenOrigins.add(originKey);
      const parent = saved.parent && all.get(saved.parent);
      const archived = !active.has(saved.latest.address) && !!saved.log;
      let count;
      if (archived && target && (sameRun(target, saved.latest) || sameRun(target, saved.origin))) {
        try {
          count = archive
            .family(saved, active)
            .filter((item) => !active.has(item.latest.address)).length;
        } catch {
          count = 0;
        }
      }
      result.push({
        ...(current ?? {
          address: saved.latest.address,
          createdAt: saved.latest.createdAt,
          updatedAt: saved.latest.createdAt,
          title: saved.title ?? saved.agent,
          program: saved.agent,
          workspace: label(basename(entry.cwd)),
          status: "finished" as const,
          exitCode: null,
        }),
        workspace: current?.workspace || label(basename(entry.cwd)),
        native: {
          agent: saved.agent,
          parent: parent ? parent.latest.address : null,
          ...(entry.chatProjectId ? { projectId: entry.chatProjectId as ProjectId } : {}),
          origin: saved.origin,
          ...(archived ? { archived: true } : {}),
          ...(count !== undefined ? { resumeCount: count } : {}),
          ...(saved.title ? { caption: saved.title } : {}),
          ...(saved.options?.model ? { model: saved.options.model } : {}),
          ...(saved.options?.effort ? { effort: saved.options.effort } : {}),
          ...(saved.options?.permissionMode
            ? { permissionMode: saved.options.permissionMode }
            : {}),
        },
      });
    }
  }
  return result;
}

function claimedFor(archive: NativeArchive, coreId: string, exceptId: string) {
  const paths = new Set<string>();
  const ids = new Set<string>();
  for (const item of archive.all(coreId).values()) {
    if (item.id === exceptId) continue;
    if (item.agent === "opencode" && item.log?.id) ids.add(item.log.id);
    else if (item.agent !== "opencode") {
      const p = archive.path(item);
      if (p) paths.add(p);
    }
  }
  return { paths, ids };
}

async function bindLog(
  config: NativeLaunch,
  coreId: string,
  row: Row,
  signal: AbortSignal,
  required = false,
) {
  const archive = config.archive;
  const saved = savedFor(config, coreId, row);
  const home = config.agents.find((a) => a.agent === saved?.agent)?.sessionHome;
  if (!archive || !saved || row.state !== "live" || !home || !row.pid) {
    if (required) throw new HerdrError({ reason: "history" });
    return;
  }
  if (saved.agent === "amp" || saved.agent === "devin" || saved.agent === "hermes") {
    if (required) throw new HerdrError({ reason: "history" });
    return;
  }
  try {
    const claimed = claimedFor(archive, coreId, saved.id);
    if (saved.agent === "opencode") {
      const sessionId = findOpencodeSession({
        home,
        cwd: config.cwd,
        createdAt: saved.origin.createdAt,
        title: row.status?.title ?? row.title ?? undefined,
        claimedIds: claimed.ids,
      });
      if (!sessionId || !archive.pinDb(handle(coreId, row), sessionId))
        throw new HerdrError({ reason: "history" });
      return;
    }
    const file = await transcript(
      {
        home,
        cwd: config.cwd,
        pid: row.pid,
        agent: saved.agent,
        createdAt: saved.origin.createdAt,
        claimedPaths: claimed.paths,
      },
      required ? signal : AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    );
    if (!file || (await NodeFSP.realpath(file)) !== file)
      throw new HerdrError({ reason: "history" });
    const stat = await NodeFSP.lstat(file);
    if (!stat.isFile() || !archive.pin(handle(coreId, row), file, stat))
      throw new HerdrError({ reason: "history" });
  } catch {
    if (required) throw new HerdrError({ reason: "history" });
  }
}

async function nativeExit(
  archive: NativeArchive,
  config: NativeLaunch,
  latest: HerdrTarget,
  request: Request,
) {
  const { coreId } = latest;
  let member = archive.find(latest);
  const seen = new Set<string>();
  while (member && !member.ended && !seen.has(member.id)) {
    seen.add(member.id);
    const address = member.latest.address;
    let item;
    try {
      item = decodeTerminal(await request("terminal.get", { terminal: address }));
    } catch (err) {
      if (isHerdrError(err) && err.reason === "unavailable") return;
      throw err;
    }
    if (
      item.state !== "finished" ||
      !sameRun(handle(coreId, item), member.latest) ||
      owner(config, coreId, item) !== member.agent
    )
      return;
    if (item.reason === "exited" && item.exit_code)
      return { agent: member.agent, code: item.exit_code, address };
    // A stopped parent also ends its children. Only a real failure in their own family is actionable.
    if (item.reason !== "killed" || !member.parent) return;
    member = archive.all(coreId).get(member.parent);
  }
}

export function observeCore(
  path: string,
  input: HerdrSnapshotInput,
  signal: AbortSignal,
  config?: NativeLaunch,
  history?: NativeChatIndex,
  enrich?: (
    launch: NativeLaunch,
    input: HerdrSnapshotInput,
  ) => Partial<Record<HerdrAgent, LaunchAgentExtras>>,
  allLaunches?: readonly NativeLaunch[],
): Promise<HerdrSnapshot> {
  const all =
    input.includeFinished &&
    !(input.chat && (config?.archive || allLaunches?.some((l) => l.archive)));
  return withCore(path, all, signal, async (hello, list, request) => {
    const launch = config && supportsControl(hello) ? config : undefined;
    const launches: NativeLaunch[] = [];
    if (supportsControl(hello)) {
      const seen = new Set<string>();
      for (const candidate of [...(launch ? [launch] : []), ...(allLaunches ?? [])]) {
        const key = candidate.chatProjectId ?? candidate.cwd;
        if (seen.has(key)) continue;
        seen.add(key);
        launches.push(candidate);
      }
    }
    const visible = list.terminals
      .filter((row) => localAddress(row.address) && (input.includeFinished || row.state === "live"))
      .map((row) => {
        const matchedLaunch =
          launches.find((candidate) => owner(candidate, hello.core.id, row)) ?? launch;
        return summarize(row, hello.core.id, matchedLaunch);
      });
    const terminals =
      input.chat && launches.some((entry) => entry.archive)
        ? chatView(visible, launches, launch, hello.core.id, input.target)
        : visible;
    const target = input.target;
    let output = null;
    const current =
      target && target.coreId === hello.core.id
        ? terminals.find(
            (t) =>
              (t.address === target.address && t.createdAt === target.createdAt) ||
              (!!t.native?.origin && sameRun(t.native.origin, target)),
          )
        : undefined;
    const activeLaunch =
      (current?.native?.projectId
        ? launches.find((entry) => entry.chatProjectId === current.native?.projectId)
        : undefined) ?? launch;
    const activeArchive = activeLaunch?.archive;
    let conversation;
    if (input.chat && launches.some((entry) => entry.archive)) {
      // A user can switch tabs before the first answer. Pin those files while their PIDs still exist.
      const waiting = list.terminals.flatMap((t) => {
        if (t.state !== "live" || t.address === current?.address) return [];
        const matched = launches.find(
          (entry) =>
            entry.archive &&
            owner(entry, hello.core.id, t) &&
            !savedFor(entry, hello.core.id, t)?.log,
        );
        return matched ? [{ terminal: t, launch: matched }] : [];
      });
      if (waiting.length)
        await Promise.all(
          waiting
            .slice(0, 3)
            .map((item) => bindLog(item.launch, hello.core.id, item.terminal, signal)),
        );
    }
    if (current?.native && activeLaunch?.chatProjectId && history && input.conversation && target) {
      const agent = current.native.agent;
      const home = activeLaunch.agents.find((a) => a.agent === agent)?.sessionHome;
      const row = list.terminals.find(
        (t) => t.address === current.address && t.created_ms === current.createdAt,
      );
      const latest = {
        coreId: hello.core.id,
        address: current.address,
        createdAt: current.createdAt,
      };
      if (home && (row || current.native.origin))
        conversation = await history.read(
          {
            target: latest,
            agent,
            home,
            cwd: activeLaunch.cwd,
            pid: row?.pid ?? undefined,
            turn: row?.turn ?? 0,
            title: row?.status?.title ?? row?.title ?? current.title,
            finished: current.status === "finished",
            ...(activeArchive ? { archive: activeArchive } : {}),
          },
          input.conversation,
          signal,
        );
      if (conversation?.messages && activeArchive) {
        const aliases = new Map<string, string>();
        for (const member of activeArchive.all(hello.core.id).values()) {
          for (const address of member.previousAddresses ?? [])
            aliases.set(address, member.latest.address);
        }
        conversation = {
          ...conversation,
          messages: conversation.messages.map((m) =>
            m.from ? { ...m, from: aliases.get(m.from) ?? m.from } : m,
          ),
        };
      }
    }
    const archived = !!input.chat && current?.status === "finished";
    const failure =
      archived &&
      activeArchive &&
      activeLaunch &&
      current?.native?.origin &&
      hello.methods.includes("terminal.get")
        ? await nativeExit(
            activeArchive,
            activeLaunch,
            { coreId: hello.core.id, address: current.address, createdAt: current.createdAt },
            request,
          )
        : undefined;
    const noTranscriptAgent = !!current?.native && !hasTranscriptAgent(current.native.agent);
    if (
      current &&
      (!archived || (failure && input.conversation?.screen)) &&
      (!input.conversation ||
        input.conversation.screen ||
        noTranscriptAgent ||
        current.status === "blocked" ||
        current.status === "error" ||
        current.status === "unknown")
    ) {
      // Requesting scrollback makes Core scroll a live fullscreen TUI to reconstruct its history.
      const lines = current.native && current.status !== "finished" ? 0 : 200;
      const read = decodeOutput(
        await request("terminal.read", { terminal: failure?.address ?? current.address, lines }),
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
      ...(launch ? { launch: launchChoices(launch, enrich?.(launch, input)) } : {}),
      terminals,
      hiddenFinished: list.hidden_finished,
      ...(conversation ? { conversation } : {}),
      ...(failure ? { nativeExit: { agent: failure.agent, code: failure.code } } : {}),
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

async function resumeFamily(
  config: NativeLaunch,
  target: HerdrTarget,
  rows: readonly Row[],
  request: Request,
  signal: AbortSignal,
) {
  const archive = config.archive;
  const saved = archive?.find(target);
  if (!archive || !saved || !saved.log) throw new HerdrError({ reason: "history" });
  const { coreId } = target;
  const active = new Set(
    rows.filter((r) => r.state === "live" && owner(config, coreId, r)).map((r) => r.address),
  );
  const family = archive.family(saved, active);
  return archive.lock(family, async () => {
    const available = new Map<string, HerdrTarget>();
    for (const member of family) {
      const last = rows.find((t) => t.address === member.latest.address);
      if (
        (last && owner(config, coreId, last) !== member.agent) ||
        rows.some((t) => t.state === "live" && t.labels?.tianshu_chat === member.id && t !== last)
      )
        throw new HerdrError({ reason: "unavailable" });
      if (last?.state === "live") {
        if (member.id === saved.id) throw new HerdrError({ reason: "busy" });
        available.set(member.id, member.latest);
      }
    }
    for (const member of family) {
      if (available.has(member.id)) continue;
      signal.throwIfAborted();
      const parent = member.parent ? available.get(member.parent) : undefined;
      if (!member.log || (member.parent && !parent) || archive.find(member.latest) !== member)
        throw new HerdrError({ reason: "history" });
      archive.check(member);
      const params = launchParams(
        config,
        member.agent,
        parent?.address,
        member.id,
        member.log.id,
        member.options,
      );
      const row = decodeTerminal(await request("terminal.run", params));
      if (
        !localAddress(row.address) ||
        row.state !== "live" ||
        row.labels?.tianshu_chat !== member.id ||
        managedAgent(config, row, member.log.id, member.options) !== member.agent ||
        (row.parent ?? null) !== (parent?.address ?? null)
      )
        throw new HerdrError({ reason: "uncertain" });
      const actual = handle(coreId, row);
      archive.started(member.id, member.agent, actual, member.parent, member.options);
      available.set(member.id, actual);
    }
    return available.get(saved.id)!;
  });
}

export function controlCore(
  path: string,
  input: HerdrControlInput,
  signal: AbortSignal,
  config: NativeLaunch,
  now: () => number,
): Promise<HerdrTarget> {
  return withCore(path, input.action.kind === "resume", signal, async (hello, list, request) => {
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
        !owner(config, coreId, row)
      ) {
        throw new HerdrError({ reason: "unavailable" });
      }
      return row;
    };
    const { action } = input;
    const archive = config.archive;
    if (action.kind === "resume") {
      if (action.target.coreId !== coreId) throw new HerdrError({ reason: "unavailable" });
      return resumeFamily(config, action.target, list.terminals, request, signal);
    }
    if (action.kind === "start") {
      const parent = action.parent ? resolve(action.parent) : null;
      const id = archive ? NodeCrypto.randomUUID() : undefined;
      const parentRecord = parent ? savedFor(config, coreId, parent) : undefined;
      if (archive) {
        archive.all(coreId);
        if (parent && !parentRecord) throw new HerdrError({ reason: "unavailable" });
        if (parent && !parentRecord?.log) await bindLog(config, coreId, parent, signal);
      }
      const options: HerdrStartOptions | undefined =
        action.model || action.effort || action.permissionMode
          ? {
              ...(action.model ? { model: action.model } : {}),
              ...(action.effort ? { effort: action.effort } : {}),
              ...(action.permissionMode ? { permissionMode: action.permissionMode } : {}),
            }
          : undefined;
      const params = launchParams(config, action.agent, parent?.address, id, undefined, options);
      const row = decodeTerminal(await request("terminal.run", params));
      if (
        !localAddress(row.address) ||
        managedAgent(config, row, undefined, options) !== action.agent ||
        row.state !== "live" ||
        (id && row.labels?.tianshu_chat !== id) ||
        (row.parent ?? null) !== (parent?.address ?? null)
      )
        throw new HerdrError({ reason: "uncertain" });
      const actual = handle(coreId, row);
      if (id && archive)
        archive.started(id, action.agent, actual, parentRecord?.id ?? null, options);
      return actual;
    }
    const row = resolve(action.target);
    const terminal = row.address;
    const saved = savedFor(config, coreId, row);
    const checkBinding = async (recipient: Row) => {
      const binding = savedFor(config, coreId, recipient);
      if (!binding) return;
      await bindLog(config, coreId, recipient, signal, !!binding.log);
      signal.throwIfAborted();
    };
    switch (action.kind) {
      case "delegate": {
        const parent = resolve(action.from);
        const agent = owner(config, coreId, row);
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
        await Promise.all([checkBinding(parent), checkBinding(row)]);
        const text = await prepareNativeFiles(
          config,
          action.target,
          action.text,
          action.attachments,
          signal,
        );
        const since = now();
        const sent = decodeWait(
          await request("terminal.send", {
            terminal,
            caller: parent.address,
            text,
            wait: true,
            timeout: 90,
          }),
        );
        archive?.label(action.target, action.text);
        if (!saved?.log) await bindLog(config, coreId, row, signal);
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
            createdAt: saved?.origin.createdAt ?? row.created_ms,
            ...(archive && saved
              ? { claimedPaths: claimedFor(archive, coreId, saved.id).paths }
              : {}),
            prompt: '<hc from="' + parent.address + '">' + text + "</hc>",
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
        try {
          await checkBinding(recipient);
        } catch {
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
        await checkBinding(row);
        const text = await prepareNativeFiles(
          config,
          action.target,
          action.text,
          action.attachments,
          signal,
        );
        decodeDelivery(
          await request("terminal.send", {
            terminal,
            text,
            ...(from ? { caller: from.address } : {}),
          }),
        );
        archive?.label(action.target, action.text);
        if (!saved?.log) await bindLog(config, coreId, row, signal);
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
        if (saved && !saved.log) await bindLog(config, coreId, row, signal);
        const ended = decodeTerminal(await request("terminal.kill", { terminal }));
        if (
          ended.state !== "finished" ||
          ended.address !== terminal ||
          ended.created_ms !== row.created_ms
        ) {
          throw new HerdrError({ reason: "uncertain" });
        }
        if (saved) archive?.update(action.target, { ended: true });
        break;
      }
    }
    return action.target;
  });
}
