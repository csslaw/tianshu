import { describe, expect, it } from "@effect/vitest";
import { readPackets, encodeCall } from "./ipc.ts";
import { Cursor } from "./timeline.ts";
import { fields } from "../value.ts";

const frame = (json: string) => {
  const data = Buffer.from(json);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.byteLength);
  return Buffer.concat([header, data]);
};

describe("native node transport", () => {
  it("round trips adjacent unsigned positions when a host uses the high bit", async () => {
    const first = frame(
      '{"kind":"page","events":[],"through":9223372036854775901,"revision":9223372036854775902}',
    );
    const second = frame(
      '{"kind":"changes","through":9223372036854775902,"revision":9223372036854775903,"changes":[{"change":"is","event":{"place":{"item":"last"},"event":{"event":"turn_ended","turn":"test"}}}]}',
    );
    async function* fragmented() {
      yield first.subarray(0, 2);
      yield first.subarray(2, 9);
      yield Buffer.concat([first.subarray(9), second]);
    }
    const stream = readPackets(fragmented());
    const cursor = new Cursor(
      async (request) => {
        const q = fields(request.request);
        if (q.do === "changes") {
          expect(String(q.after)).toBe("9223372036854775901");
          expect(encodeCall(request)).toContain('"after":9223372036854775901');
        }
        const packet = await stream.next();
        if (packet.done) throw new Error("extra read");
        return packet.value;
      },
      { machine: "studio", resident: "demo" },
    );
    const signal = new AbortController().signal;
    await cursor.begin(signal);
    expect(await cursor.take(signal)).toEqual({ event: "turn_ended", turn: "test" });
  });
  it("recovers across a rotated timeline without echoing earlier records or a replayed change", async () => {
    const node = { machine: "remote", resident: "chat" };
    const entry = (item: string) => ({ place: { item }, event: { event: "finished", turn: item } });
    const scripted = [
      { kind: "page", through: 2, revision: 2, events: [entry("past"), entry("anchor")] },
      { kind: "reread" },
      { kind: "page", through: 5, revision: 6, events: [entry("last")], older: { item: "last" } },
      {
        kind: "page",
        through: 5,
        revision: 6,
        events: [entry("past"), entry("anchor"), entry("one"), entry("two")],
      },
      {
        kind: "changes",
        through: 7,
        revision: 8,
        changes: [
          { change: "is", event: entry("last") },
          { change: "is", event: entry("next") },
        ],
      },
    ];
    const requests: unknown[] = [];
    const cursor = new Cursor(async (q) => {
      requests.push(q.request);
      const response = scripted.shift();
      if (!response) throw new Error("Unexpected read");
      return response;
    }, node);
    const signal = new AbortController().signal;
    await cursor.begin(signal);
    for (const turn of ["one", "two", "last", "next"])
      expect(await cursor.take(signal)).toEqual({ event: "finished", turn });
    expect(requests[3]).toMatchObject({ from: { from: "before", place: { item: "last" } } });
    expect(requests.at(-1)).toMatchObject({ do: "changes", after: 5 });
  });
  it("stops when the anchor of a resumed conversation can no longer be verified", async () => {
    const scripted = [
      {
        kind: "page",
        through: 1,
        revision: 1,
        events: [{ place: { item: "original" }, event: { event: "heard" } }],
      },
      { kind: "reread" },
      {
        kind: "page",
        through: 1,
        revision: 1,
        events: [{ place: { item: "other" }, event: { event: "heard" } }],
      },
    ];
    const cursor = new Cursor(async () => scripted.shift()!, {
      machine: "remote",
      resident: "chat",
    });
    const signal = new AbortController().signal;
    await cursor.begin(signal);
    await expect(cursor.take(signal)).rejects.toMatchObject({ reason: "unconfirmed" });
  });
  it("rejects oversized frames before allocating the payload", async () => {
    async function* excessive() {
      yield Buffer.from([255, 255, 255, 255]);
    }
    await expect(readPackets(excessive()).next()).rejects.toMatchObject({ reason: "too-large" });
  });
});
