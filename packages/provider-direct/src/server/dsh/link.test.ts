// @effect-diagnostics nodeBuiltinImport:off -- Loopback DSH protocol fixture for testing link peer revocation and mux behavior.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import { describe, expect, it } from "@effect/vitest";
import { isDirectError, type Fields } from "../value.ts";
import { dshLink } from "./link.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const len = payload.byteLength;
  if (len < 126) {
    const header = Buffer.allocUnsafe(2);
    header[0] = 0x81;
    header[1] = len;
    return Buffer.concat([header, payload]);
  }
  if (len < 65536) {
    const header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.allocUnsafe(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([header, payload]);
}

function encodeControlFrame(opcode: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.allocUnsafe(2);
  header[0] = 0x80 | opcode;
  header[1] = payload.byteLength;
  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer: Buffer): {
  frames: Array<{ opcode: number; payload: Buffer }>;
  rest: Buffer;
} {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;
  while (offset + 2 <= buffer.byteLength) {
    const first = buffer[offset]!;
    const second = buffer[offset + 1]!;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let headerLen = 2;
    if (length === 126) {
      if (offset + 4 > buffer.byteLength) break;
      length = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (length === 127) {
      if (offset + 10 > buffer.byteLength) break;
      length = Number(buffer.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }
    const maskLen = masked ? 4 : 0;
    const total = headerLen + maskLen + length;
    if (offset + total > buffer.byteLength) break;
    const payload = Buffer.from(buffer.subarray(offset + headerLen + maskLen, offset + total));
    if (masked) {
      const mask = buffer.subarray(offset + headerLen, offset + headerLen + 4);
      for (let i = 0; i < payload.byteLength; i++) {
        payload[i] = payload[i]! ^ mask[i % 4]!;
      }
    }
    frames.push({ opcode, payload });
    offset += total;
  }
  return { frames, rest: buffer.subarray(offset) };
}

interface EventResultRecord {
  readonly cookie: string;
  readonly args: Fields;
}

function startDshFixture(options?: { rejectAll?: boolean }) {
  const livePeers = new Set<string>();
  const activeMuxCookies = new Map<string, NodeNet.Socket>();
  const openSockets = new Set<NodeNet.Socket>();
  const closeWaiters: Array<{ count: number; resolve: () => void }> = [];
  const eventResults: EventResultRecord[] = [];
  let nextPeerId = 0;
  let connectCount = 0;
  let upgradeCount = 0;
  let conflictCount = 0;
  let closedSocketCount = 0;
  let activeEventStream: { socket: NodeNet.Socket; streamId: string; cookie: string } | undefined;

  const notifyCloseWaiters = () => {
    for (let i = closeWaiters.length - 1; i >= 0; i--) {
      if (closedSocketCount >= closeWaiters[i]!.count) {
        closeWaiters.splice(i, 1)[0]!.resolve();
      }
    }
  };

  const server = NodeHttp.createServer((req, res) => {
    const cookie = req.headers.cookie ?? "";
    const url = req.url ?? "/";
    let rawBody = "";
    req.on("data", (chunk: Buffer) => {
      rawBody += chunk.toString("utf8");
    });
    req.on("end", () => {
      if (options?.rejectAll || !livePeers.has(cookie)) {
        res.writeHead(401, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end("unauthorized");
        return;
      }
      if (url === "/api/$events/result") {
        let parsed: Fields = {};
        try {
          parsed = JSON.parse(rawBody) as Fields;
        } catch {
          parsed = {};
        }
        const args = ((parsed.payload as Fields | undefined)?.args ?? {}) as Fields;
        if (!activeEventStream || activeEventStream.cookie !== cookie) {
          res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
          res.end("forbidden");
          return;
        }
        eventResults.push({ cookie, args });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ result: { ok: true, value: true } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { ok: true, value: { ok: true } } }));
    });
  });

  server.on("upgrade", (req, socket: NodeNet.Socket, head) => {
    const cookie = req.headers.cookie ?? "";
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname !== "/api/remote.mux") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (options?.rejectAll || !livePeers.has(cookie)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    if (activeMuxCookies.has(cookie)) {
      conflictCount++;
      socket.end(
        [
          "HTTP/1.1 409 Conflict",
          "Connection: close",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Length: 8",
          "",
          "conflict",
        ].join("\r\n"),
      );
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    upgradeCount++;
    activeMuxCookies.set(cookie, socket);
    openSockets.add(socket);

    const accept = NodeCrypto.createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );

    let pending: Buffer = Buffer.from(head);
    const sendJson = (value: unknown) => {
      if (!socket.destroyed) socket.write(encodeTextFrame(JSON.stringify(value)));
    };

    const handleFrame = (frame: { opcode: number; payload: Buffer }) => {
      if (frame.opcode === 0x08) {
        if (!socket.destroyed) {
          socket.write(encodeControlFrame(0x08));
          socket.end();
        }
        return;
      }
      if (frame.opcode === 0x09) {
        if (!socket.destroyed) socket.write(encodeControlFrame(0x0a, frame.payload));
        return;
      }
      if (frame.opcode !== 0x01) return;
      const msg = JSON.parse(frame.payload.toString("utf8")) as Fields;
      const streamId = typeof msg.streamId === "string" ? msg.streamId : "";
      if (msg.type === "open" && msg.endpoint === "session/follow") {
        sendJson({
          type: "item",
          streamId,
          value: { type: "snapshot", cursor: 10, records: [] },
        });
      } else if (msg.type === "open" && msg.endpoint === "$events") {
        activeEventStream = { socket, streamId, cookie };
        sendJson({
          type: "item",
          streamId,
          value: { type: "ready", clientId: "client-1" },
        });
      } else if (
        msg.type === "cancel" &&
        activeEventStream?.socket === socket &&
        activeEventStream.streamId === streamId
      ) {
        activeEventStream = undefined;
      }
    };

    const processPending = () => {
      const decoded = decodeFrames(pending);
      pending = Buffer.from(decoded.rest);
      for (const frame of decoded.frames) handleFrame(frame);
    };

    if (pending.byteLength > 0) processPending();
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      processPending();
    });
    socket.once("close", () => {
      openSockets.delete(socket);
      if (activeMuxCookies.get(cookie) === socket) {
        activeMuxCookies.delete(cookie);
      }
      if (activeEventStream?.socket === socket) {
        activeEventStream = undefined;
      }
      // Mirrors DSH host-authentication-token: closing /api/remote.mux revokes the API peer cookie synchronously.
      livePeers.delete(cookie);
      closedSocketCount++;
      notifyCloseWaiters();
    });
  });

  const started = new Promise<string>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Expected loopback TCP server address"));
        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });

  return {
    started,
    get connectCount() {
      return connectCount;
    },
    get upgradeCount() {
      return upgradeCount;
    },
    get conflictCount() {
      return conflictCount;
    },
    get eventResults() {
      return eventResults;
    },
    revoke(cookie: string) {
      livePeers.delete(cookie);
    },
    mintHost() {
      return {
        async connect() {
          const origin = await started;
          connectCount++;
          const cookie = `dsh-auth-test=${++nextPeerId}`;
          if (!options?.rejectAll) livePeers.add(cookie);
          return { origin, cookie };
        },
      };
    },
    pushEvent(frame: Fields) {
      if (!activeEventStream) throw new Error("No active $events stream");
      activeEventStream.socket.write(
        encodeTextFrame(
          JSON.stringify({ type: "item", streamId: activeEventStream.streamId, value: frame }),
        ),
      );
    },
    waitForSocketClose(count: number) {
      if (closedSocketCount >= count) return Promise.resolve();
      return new Promise<void>((resolve) => {
        closeWaiters.push({ count, resolve });
      });
    },
    async close() {
      for (const socket of openSockets) socket.destroy();
      openSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("DSH link", () => {
  it("re-authenticates on the next turn after closing /api/remote.mux revokes the API peer cookie", async () => {
    const server = startDshFixture();
    await server.started;
    const link = dshLink(server.mintHost());
    const signal = new AbortController().signal;
    try {
      await link.call("models/catalog", {}, signal);
      const feed1 = await link.follow({ address: "s1" }, signal, () => {});
      await feed1.opening;
      feed1.close();
      await server.waitForSocketClose(1);

      await link.call("models/catalog", {}, signal);
      const feed2 = await link.follow({ address: "s1" }, signal, () => {});
      await feed2.opening;
      feed2.close();
      await server.waitForSocketClose(2);

      expect(server.connectCount).toBe(2);
      expect(server.conflictCount).toBe(0);
    } finally {
      link.dispose();
      await server.close();
    }
  });

  it("multiplexes session/follow and $events over one /api/remote.mux socket without 409 Conflict", async () => {
    const server = startDshFixture();
    await server.started;
    const link = dshLink(server.mintHost());
    const signal = new AbortController().signal;
    try {
      const feed = await link.follow({ address: "s1" }, signal, () => {});
      await feed.opening;

      const received = Promise.withResolvers<Fields>();
      const events = await link.events!(signal, (frame) => {
        received.resolve(frame);
      });

      server.pushEvent({
        type: "waterfall",
        event: "approval/request",
        eventId: "ev-1",
        agentId: "agent-1",
        request: { toolName: "bash" },
      });
      const frame = await received.promise;
      expect(frame).toMatchObject({ event: "approval/request", eventId: "ev-1" });

      await events.answer("ev-1", { kind: "result", value: "allowed-once" }, signal);
      expect(server.upgradeCount).toBe(1);
      expect(server.conflictCount).toBe(0);
      expect(server.eventResults).toHaveLength(1);
      expect(server.eventResults[0]?.args).toEqual({
        clientId: "client-1",
        eventId: "ev-1",
        outcome: { kind: "result", value: "allowed-once" },
      });

      events.close();
      await link.call("models/catalog", {}, signal);
      expect(server.connectCount).toBe(1);

      feed.close();
      await server.waitForSocketClose(1);
    } finally {
      link.dispose();
      await server.close();
    }
  });

  it("re-authenticates once on a stale cached peer 401 and surfaces unauthorized when fresh credentials fail", async () => {
    const server = startDshFixture();
    await server.started;
    const link = dshLink(server.mintHost());
    const signal = new AbortController().signal;
    try {
      await link.call("models/catalog", {}, signal);
      server.revoke("dsh-auth-test=1");
      await link.call("models/catalog", {}, signal);
      expect(server.connectCount).toBe(2);
    } finally {
      link.dispose();
      await server.close();
    }

    const rejecting = startDshFixture({ rejectAll: true });
    await rejecting.started;
    const badLink = dshLink(rejecting.mintHost());
    try {
      let caught: unknown;
      try {
        await badLink.call("models/catalog", {}, signal);
      } catch (error) {
        caught = error;
      }
      expect(isDirectError(caught)).toBe(true);
      expect(isDirectError(caught) ? caught.reason : undefined).toBe("unauthorized");
    } finally {
      badLink.dispose();
      await rejecting.close();
    }
  });
});
