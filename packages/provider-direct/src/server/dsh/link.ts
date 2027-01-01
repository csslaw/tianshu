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
export interface RemoteEventStream {
  answer: (eventId: string, outcome: Fields, signal: AbortSignal) => Promise<void>;
  close: () => void;
}
export interface Connection {
  call: (method: string, args: Fields, signal: AbortSignal) => Promise<Fields>;
  follow: (
    request: Fields,
    signal: AbortSignal,
    receive: (data: Fields) => void,
  ) => Promise<Follow>;
  events?: (
    signal: AbortSignal,
    receive: (frame: Fields, stream: RemoteEventStream) => void,
  ) => Promise<RemoteEventStream>;
  dispose: () => void;
}

interface MuxHandlers {
  readonly onFrame: (frame: Fields) => void;
  readonly onLost: () => void;
}

interface Mux {
  readonly peer: Peer;
  readonly open: (
    streamId: string,
    endpoint: string,
    payload: Fields,
    handlers: MuxHandlers,
  ) => void;
  readonly release: (streamId: string, sendCancel: boolean) => void;
  readonly close: () => void;
}

function createMux(peer: Peer, onDrop: () => void): Mux {
  const socket = new WebSocket(peer.origin.replace(/^http:/u, "ws:") + "/api/remote.mux", {
    headers: { cookie: peer.cookie },
  });
  const streams = new Map<string, MuxHandlers>();
  const queuedOpens: string[] = [];
  let alive = true;

  const close = () => {
    if (!alive) return;
    alive = false;
    queuedOpens.length = 0;
    const lost = [...streams.values()];
    streams.clear();
    onDrop();
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close();
    }
    for (const handlers of lost) handlers.onLost();
  };

  socket.onopen = () => {
    if (!alive) return;
    for (const message of queuedOpens) socket.send(message);
    queuedOpens.length = 0;
  };
  socket.onclose = close;
  socket.onerror = close;
  socket.onmessage = (event) => {
    if (!alive || typeof event.data !== "string") return;
    try {
      const frame = fields(JSON.parse(event.data));
      const streamId = typeof frame.streamId === "string" ? frame.streamId : undefined;
      if (!streamId) return;
      streams.get(streamId)?.onFrame(frame);
    } catch {
      close();
    }
  };

  return {
    peer,
    open(streamId, endpoint, payload, handlers) {
      if (!alive) {
        handlers.onLost();
        return;
      }
      streams.set(streamId, handlers);
      const message = JSON.stringify({ type: "open", streamId, endpoint, payload });
      if (socket.readyState === WebSocket.OPEN) socket.send(message);
      else if (socket.readyState === WebSocket.CONNECTING) queuedOpens.push(message);
      else {
        streams.delete(streamId);
        handlers.onLost();
      }
    },
    release(streamId, sendCancel) {
      if (!streams.delete(streamId)) return;
      if (sendCancel && alive && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "cancel", streamId }));
      }
      if (streams.size === 0 && alive) close();
    },
    close,
  };
}

function openFollow(
  mux: Mux,
  streamId: string,
  request: Fields,
  signal: AbortSignal,
  receive: (data: Fields) => void,
): Follow {
  const opening = Promise.withResolvers<Fields>();
  const ended = Promise.withResolvers<void>();
  let active = true;
  let ready = false;
  const deadline = AbortSignal.timeout(30000);
  const finish = (sendCancel: boolean) => {
    if (!active) return;
    active = false;
    signal.removeEventListener("abort", close);
    deadline.removeEventListener("abort", timeout);
    mux.release(streamId, sendCancel);
    if (!ready) {
      opening.reject(new DirectError({ reason: signal.aborted ? "interrupted" : "offline" }));
    }
    ended.resolve();
  };
  const close = () => finish(true);
  const timeout = () => finish(true);
  mux.open(
    streamId,
    "session/follow",
    { args: { request } },
    {
      onLost() {
        finish(false);
      },
      onFrame(frame) {
        if (!active) return;
        const data = fields(frame.value);
        if (frame.type === "error") {
          if (!ready) opening.reject(new DirectError({ reason: "missing" }));
          finish(false);
        } else if (frame.type === "end") {
          finish(false);
        } else if (frame.type === "item" && !ready && data.type === "snapshot") {
          ready = true;
          deadline.removeEventListener("abort", timeout);
          opening.resolve(data);
        } else if (frame.type === "item" && ready) {
          receive(data);
        }
      },
    },
  );
  if (active) {
    deadline.addEventListener("abort", timeout, { once: true });
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) close();
  }
  return { close, opening: opening.promise, ended: ended.promise };
}

function openEvents(
  mux: Mux,
  streamId: string,
  signal: AbortSignal,
  receive: (frame: Fields, stream: RemoteEventStream) => void,
): Promise<RemoteEventStream> {
  const ready = Promise.withResolvers<RemoteEventStream>();
  let active = true;
  let clientId: string | undefined;
  const deadline = AbortSignal.timeout(10000);
  const finish = (sendCancel: boolean) => {
    if (!active) return;
    active = false;
    signal.removeEventListener("abort", close);
    deadline.removeEventListener("abort", close);
    mux.release(streamId, sendCancel);
    if (!clientId) {
      ready.reject(new DirectError({ reason: signal.aborted ? "interrupted" : "offline" }));
    }
  };
  const close = () => finish(true);
  const handle: RemoteEventStream = {
    async answer(eventId, outcome, callSignal) {
      if (!clientId) throw new DirectError({ reason: "offline" });
      const response = await fetch(mux.peer.origin + "/api/$events/result", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([callSignal, AbortSignal.timeout(15000)]),
        headers: { cookie: mux.peer.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          rpcId: NodeCrypto.randomUUID(),
          method: "$events/result",
          payload: { args: { clientId, eventId, outcome } },
        }),
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new DirectError({ reason: "unauthorized" });
      }
      const payload = await response.json().catch(() => undefined);
      const result = fields(fields(payload).result);
      if (!response.ok || result.ok !== true) {
        throw new DirectError({ reason: "request" });
      }
    },
    close,
  };
  mux.open(
    streamId,
    "$events",
    { args: {} },
    {
      onLost() {
        finish(false);
      },
      onFrame(frame) {
        if (!active) return;
        const data = fields(frame.value);
        if (frame.type === "error" || frame.type === "end") {
          finish(false);
          return;
        }
        if (frame.type !== "item") return;
        if (!clientId) {
          const id = typeof data.clientId === "string" ? data.clientId : undefined;
          if (data.type === "ready" && id) {
            clientId = id;
            deadline.removeEventListener("abort", close);
            ready.resolve(handle);
          }
          return;
        }
        receive(data, handle);
      },
    },
  );
  if (active) {
    deadline.addEventListener("abort", close, { once: true });
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) close();
  }
  return ready.promise;
}

interface Session {
  readonly promise: Promise<Peer>;
  peer?: Peer;
}

export function dshLink(host: Pick<DshHost, "connect">): Connection {
  let session: Session | undefined;
  let mux: Mux | undefined;
  let closed = false;
  let current: Follow | undefined;
  let nextStreamId = 0;

  const invalidate = (target?: Peer) => {
    if (target && session && session.peer !== target) return;
    if (mux && (!target || mux.peer === target)) {
      const stale = mux;
      mux = undefined;
      stale.close();
    }
    if (!target || session?.peer === target) {
      session = undefined;
    }
  };

  const connect = async (signal: AbortSignal): Promise<{ peer: Peer; reused: boolean }> => {
    if (closed) throw new DirectError({ reason: "offline" });
    if (signal.aborted) throw new DirectError({ reason: "interrupted" });
    const reused = session !== undefined;
    if (!session) {
      const next: Session = {
        promise: host.connect().then(
          (peer) => {
            next.peer = peer;
            return peer;
          },
          () => {
            if (session === next) session = undefined;
            throw new DirectError({ reason: "offline" });
          },
        ),
      };
      session = next;
    }
    const peer = await session.promise;
    if (closed || signal.aborted) throw new DirectError({ reason: "interrupted" });
    return { peer, reused };
  };

  const getMux = (peer: Peer): Mux => {
    if (mux?.peer === peer) return mux;
    if (mux) {
      const stale = mux;
      mux = undefined;
      stale.close();
    }
    const created = createMux(peer, () => {
      if (mux === created) mux = undefined;
      invalidate(peer);
    });
    mux = created;
    return created;
  };

  const attempt = async (
    method: string,
    args: Fields,
    signal: AbortSignal,
    retryOnUnauthorized: boolean,
  ): Promise<Fields> => {
    const { peer, reused } = await connect(signal);
    try {
      const response = await fetch(peer.origin + "/api/" + method, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
        headers: { cookie: peer.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          type: "client-request",
          rpcId: NodeCrypto.randomUUID(),
          method,
          payload: { args },
        }),
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        if (response.status === 401 && retryOnUnauthorized && reused) {
          invalidate(peer);
          return await attempt(method, args, signal, false);
        }
        if (response.status === 401) invalidate(peer);
        throw new DirectError({ reason: "unauthorized" });
      }
      const payload = await response.json().catch(() => undefined);
      const result = fields(fields(payload).result);
      if (!response.ok || result.ok !== true) {
        const code = fields(result.error).code;
        if (code === "session/queue-item-not-found") throw new DirectError({ reason: "missing" });
        if (response.status >= 500 && payload === undefined) {
          invalidate(peer);
          throw new DirectError({
            reason: method === "session/prompt" ? "unconfirmed" : "offline",
          });
        }
        throw new DirectError({ reason: "request" });
      }
      if (typeof result.value === "boolean") return { accepted: result.value };
      return fields(result.value);
    } catch (error) {
      if (isDirectError(error)) throw error;
      invalidate(peer);
      throw new DirectError({
        reason: signal.aborted
          ? "interrupted"
          : method === "session/prompt"
            ? "unconfirmed"
            : "offline",
      });
    }
  };

  return {
    call(method, args, signal) {
      return attempt(method, args, signal, true);
    },
    async follow(request, signal, receive) {
      current?.close();
      const { peer } = await connect(signal);
      current = openFollow(getMux(peer), "s" + String(++nextStreamId), request, signal, receive);
      return current;
    },
    async events(signal, receive) {
      const { peer } = await connect(signal);
      return openEvents(getMux(peer), "e" + String(++nextStreamId), signal, receive);
    },
    dispose() {
      closed = true;
      current?.close();
      invalidate();
    },
  };
}
