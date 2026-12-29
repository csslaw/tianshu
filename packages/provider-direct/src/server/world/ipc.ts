// @effect-diagnostics nodeBuiltinImport:off -- The node exposes a Unix socket or a native Windows named pipe.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import { isDirectError, DirectError, fields, type Fields } from "../value.ts";

export type WorldRequest = Fields & {
  readonly call:
    | "world_now"
    | "agents"
    | "timeline"
    | "open"
    | "talk"
    | "stop"
    | "control"
    | "upload"
    | "agent_logins"
    | "agent_usage"
    | "login"
    | "login_with_token"
    | "account"
    | "project"
    | "skill_files"
    | "watch"
    | "accounts"
    | "plan_read"
    | "offers"
    | "plan_write";
};
export type WorldCall = (
  request: WorldRequest,
  signal: AbortSignal,
  body?: Uint8Array,
  live?: (event: Fields) => void,
) => Promise<Fields>;
const hello = {
  protocol: 13,
  notices: 1,
  shapes: 3,
  version: "tianshu/1",
  peer: { kind: "command", resident: null, session: null },
};
const maxFrame = 64 * 1024 * 1024;

// Same address as the upstream platform crate, including the verbatim Windows path prefix.
export function windowsPipe(canonical: string) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(NodePath.win32.toNamespacedPath(canonical), "utf16le")) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return "\\\\.\\pipe\\fastctx-node-" + hash.toString(16).padStart(16, "0");
}

export async function nodeEndpoint(home: string) {
  const root = NodePath.join(home, "world");
  return NodePath.sep === "\\"
    ? windowsPipe(
        await NodeFSP.realpath(root).catch(() => {
          throw new DirectError({ reason: "offline" });
        }),
      )
    : NodePath.join(root, "node.sock");
}

async function write(socket: NodeNet.Socket, bytes: Uint8Array) {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(bytes.byteLength);
  if (!socket.write(header)) await NodeEvents.EventEmitter.once(socket, "drain");
  if (bytes.length && !socket.write(bytes)) await NodeEvents.EventEmitter.once(socket, "drain");
}

// Asset-backed timelines use the high bit of a u64. Preserve the integer on both legs.
function decode(key: string, value: unknown, context?: { source?: string }): unknown {
  if (
    (key === "through" || key === "revision" || key === "sequence") &&
    typeof value === "number" &&
    !Number.isSafeInteger(value)
  ) {
    if (!context?.source || !/^\d+$/u.test(context.source))
      throw new DirectError({ reason: "incompatible" });
    return BigInt(context.source);
  }
  return value;
}

export function encodeCall(call: WorldRequest) {
  return JSON.stringify({ kind: "call", id: 1, call }, (_key, value: unknown) =>
    typeof value === "bigint" ? JSON.rawJSON(value.toString()) : value,
  );
}

export async function* readPackets(source: AsyncIterable<Uint8Array>) {
  const header = Buffer.alloc(4);
  let block = header;
  let pos = 0;
  for await (const bytes of source) {
    let offset = 0;
    while (offset < bytes.length) {
      const n = Math.min(bytes.length - offset, block.length - pos);
      block.set(bytes.subarray(offset, offset + n), pos);
      offset += n;
      pos += n;
      if (pos < block.length) continue;
      pos = 0;
      if (block === header) {
        const size = header.readUInt32LE();
        if (size > maxFrame) throw new DirectError({ reason: "too-large" });
        if (!size) throw new DirectError({ reason: "incompatible" });
        block = Buffer.allocUnsafe(size);
      } else {
        const packet: unknown = JSON.parse(block.toString("utf8"), decode);
        block = header;
        yield fields(packet);
      }
    }
  }
  if (pos || block !== header) throw new DirectError({ reason: "offline" });
}

export function localWorld(home: string): WorldCall {
  return async (request, signal, body, live) => {
    const endpoint = await nodeEndpoint(home);
    signal.throwIfAborted();
    const socket = NodeNet.createConnection({ path: endpoint, signal });
    let sent = false;
    const mutation = [
      "open",
      "talk",
      "control",
      "manage",
      "login",
      "account",
      "login_with_token",
      "plan_write",
      "project",
    ].includes(request.call);
    socket.setTimeout(
      request.call === "open" || body ? 120000 : request.call === "timeline" ? 52000 : 35000,
      () => socket.destroy(new DirectError({ reason: "timeout" })),
    );
    try {
      await NodeEvents.EventEmitter.once(socket, "connect", { signal });
      await write(socket, Buffer.from(JSON.stringify(hello)));
      for await (const frame of readPackets(socket)) {
        if (!sent) {
          if (frame.kind !== "accepted") throw new DirectError({ reason: "incompatible" });
          sent = true;
          await write(socket, Buffer.from(encodeCall(request)));
          if (body) {
            for (let i = 0; i < body.length; i += 65536)
              await write(socket, body.subarray(i, i + 65536));
            await write(socket, new Uint8Array(0));
          }
          continue;
        }
        if (frame.id !== 1) continue;
        if (frame.kind === "watched" && live) {
          const watch = fields(frame.watched);
          if (watch.kind === "live") live(fields(watch.event));
          continue;
        }
        if (frame.kind !== "reply") continue;
        const result = fields(frame.reply);
        if ("Err" in result) {
          const reason = JSON.stringify(result.Err);
          if (/too large|too big/i.test(reason)) throw new DirectError({ reason: "too-large" });
          if (/not allowed|permission|no access|not authorized|revoked|forbidden/i.test(reason))
            throw new DirectError({ reason: "unauthorized" });
          if (/not online|offline|disconnected|did not answer|unreachable/i.test(reason))
            throw new DirectError({ reason: mutation ? "unconfirmed" : "offline" });
          throw new DirectError({ reason: "request" });
        }
        if (!("Ok" in result)) throw new DirectError({ reason: "incompatible" });
        return fields(result.Ok);
      }
      throw new DirectError({ reason: mutation && sent ? "unconfirmed" : "offline" });
    } catch (cause) {
      signal.throwIfAborted();
      if (isDirectError(cause) && !(sent && mutation && cause.reason === "timeout")) throw cause;
      throw new DirectError({ reason: sent && mutation ? "unconfirmed" : "offline", cause });
    } finally {
      socket.destroy();
    }
  };
}
