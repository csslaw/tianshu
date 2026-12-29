// @effect-diagnostics nodeBuiltinImport:off -- Mint request identifiers on the local socket transport.
import * as NodeCrypto from "node:crypto";
import { WebSocket, fetch } from "undici";
import { DirectError, isDirectError, fields, type Fields } from "../value.ts";
import type { Peer, DshHost } from "./host.ts";

export interface Follow {
  opening: Promise<Fields>;
  ended: Promise<void>;
  close: () => void;
}
export interface Connection {
  call: (method: string, args: Fields, signal: AbortSignal) => Promise<Fields>;
  follow: (
    request: Fields,
    signal: AbortSignal,
    receive: (data: Fields) => void,
  ) => Promise<Follow>;
  dispose: () => void;
}

function stream(
  peer: Peer,
  request: Fields,
  signal: AbortSignal,
  receive: (data: Fields) => void,
  drop: () => void,
): Follow {
  const socket = new WebSocket(peer.origin.replace(/^http:/u, "ws:") + "/api/remote.mux", {
    headers: { cookie: peer.cookie },
  });
  const opening = Promise.withResolvers<Fields>();
  const ended = Promise.withResolvers<void>();
  let active = true;
  let ready = false;
  const deadline = AbortSignal.timeout(30000);
  const close = () => {
    if (!active) return;
    active = false;
    drop();
    if (!ready)
      opening.reject(new DirectError({ reason: signal.aborted ? "interrupted" : "offline" }));
    signal.removeEventListener("abort", close);
    deadline.removeEventListener("abort", close);
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ type: "cancel", streamId: "s1" }));
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
      socket.close();
    ended.resolve();
  };
  socket.onopen = () => {
    if (!active) return;
    socket.send(
      JSON.stringify({
        type: "open",
        streamId: "s1",
        endpoint: "session/follow",
        payload: { args: { request } },
      }),
    );
  };
  const lost = close;
  socket.onclose = lost;
  socket.onerror = lost;
  socket.onmessage = (event) => {
    if (!active || typeof event.data !== "string") return;
    try {
      const frame = fields(JSON.parse(event.data));
      if (frame.streamId !== "s1") return;
      const data = fields(frame.value);
      if (frame.type === "error") {
        if (!ready) opening.reject(new DirectError({ reason: "missing" }));
        close();
      } else if (frame.type === "end") close();
      else if (frame.type === "item" && !ready && data.type === "snapshot") {
        ready = true;
        deadline.removeEventListener("abort", close);
        opening.resolve(data);
      } else if (frame.type === "item" && ready) receive(data);
    } catch {
      lost();
    }
  };
  deadline.addEventListener("abort", close, { once: true });
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) close();
  return { close, opening: opening.promise, ended: ended.promise };
}

export function dshLink(host: Pick<DshHost, "connect">): Connection {
  let pending: Promise<Peer> | undefined;
  let closed = false;
  let current: Follow | undefined;
  const connect = async (signal: AbortSignal) => {
    if (closed) throw new DirectError({ reason: "offline" });
    signal.throwIfAborted();
    pending ??= host.connect().catch(() => {
      pending = undefined;
      throw new DirectError({ reason: "offline" });
    });
    const peer = await pending;
    if (closed || signal.aborted) throw new DirectError({ reason: "interrupted" });
    return peer;
  };
  return {
    async call(method, args, signal) {
      const { origin, cookie } = await connect(signal);
      try {
        const response = await fetch(origin + "/api/" + method, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({
            type: "client-request",
            rpcId: NodeCrypto.randomUUID(),
            method,
            payload: { args },
          }),
        });
        const result = fields(fields(await response.json()).result);
        if (!response.ok || result.ok !== true) {
          const code = fields(result.error).code;
          if (code === "session/queue-item-not-found") throw new DirectError({ reason: "missing" });
          throw new DirectError({
            reason: response.status === 401 || response.status === 403 ? "unauthorized" : "request",
          });
        }
        if (typeof result.value === "boolean") return { accepted: result.value };
        return fields(result.value);
      } catch (error) {
        if (isDirectError(error)) throw error;
        pending = undefined;
        throw new DirectError({
          reason: signal.aborted
            ? "interrupted"
            : method === "session/prompt"
              ? "unconfirmed"
              : "offline",
        });
      }
    },
    async follow(request, signal, receive) {
      current?.close();
      const peer = await connect(signal);
      current = stream(peer, request, signal, receive, () => {
        pending = undefined;
      });
      return current;
    },
    dispose() {
      closed = true;
      current?.close();
      pending = undefined;
    },
  };
}
