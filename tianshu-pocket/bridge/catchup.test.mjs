import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createHistory } from "./catchup.mjs";

const start = Date.parse("2026-01-01T00:00:00Z");
const iso = (offset) => new Date(start + offset).toISOString();
const status = (...threads) => ({ environmentId: "demo", threads });
const row = (id, phase, turn = 1, when = 0) => ({
  id,
  phase,
  runId: turn ? "run:thread:" + encodeURIComponent(id) + ":ordinal:" + turn : "",
  updatedAt: iso(when),
});
function clock(t) {
  let now = start;
  t.mock.method(Date, "now", () => now);
  return (offset) => (now = start + offset);
}

NodeTest.test("silent baseline, no replay, no titles or summaries, and independent copies", (t) => {
  const tick = clock(t);
  const { record, recent } = createHistory();
  record(status(row("a", "approval"), row("b", "completed"), row("c", "running")));
  NodeAssert.deepEqual(recent(), []);
  tick(12000);
  const changed = {
    ...row("c", "completed", 1, 2500),
    title: "private title",
    summary: "private message",
  };
  record(status(changed, changed));
  record(status(changed));
  record(status({ ...changed, updatedAt: iso(3500) }));
  const expected = [{ threadId: "c", phase: "completed", at: start + 12000 }];
  NodeAssert.deepEqual(recent(), expected);
  changed.id = "updated";
  recent()[0].phase = "failed";
  NodeAssert.deepEqual(recent(), expected);
});

NodeTest.test(
  "approval, reply, failure and completion are ordered by observation, not document edits",
  (t) => {
    const tick = clock(t);
    const { record, recent } = createHistory();
    record(status(row("a", "queued")));
    const phases = ["approval", "input", "failed", "running", "completed"];
    phases.forEach((phase, i) => {
      tick((i + 1) * 12000);
      record(status(row("a", phase, i < 3 ? 1 : 2, 1 + i * 12000)));
    });
    NodeAssert.deepEqual(
      recent().map((x) => [x.phase, x.at - start]),
      [
        ["completed", 60000],
        ["failed", 36000],
        ["input", 24000],
        ["approval", 12000],
      ],
    );
  },
);

NodeTest.test("runs finishing entirely between polls, including consecutive failures", (t) => {
  const tick = clock(t);
  const { record, recent } = createHistory();
  record(status(row("a", "completed"), row("b", "failed"), row("c", "idle", 0)));
  tick(12000);
  record(
    status(
      row("a", "completed", 2, 9000),
      row("b", "failed", 2, 7000),
      row("c", "completed", 1, 3000),
    ),
  );
  NodeAssert.deepEqual(
    recent().map((x) => x.threadId),
    ["a", "b", "c"],
  );
  tick(24000);
  record(
    status(
      row("a", "completed", 1, 1000),
      row("b", "failed", 2, 7000),
      row("c", "completed", 1, 3000),
    ),
  );
  record(
    status(
      row("a", "completed", 1, 18000),
      row("b", "failed", 2, 7000),
      row("c", "completed", 1, 3000),
    ),
  );
  record(
    status(
      row("a", "completed", 2, 19000),
      row("b", "failed", 2, 7000),
      row("c", "completed", 1, 3000),
    ),
  );
  NodeAssert.equal(recent().length, 3);
});

NodeTest.test(
  "new threads need a recent first run, old history and future dates do not qualify",
  (t) => {
    const tick = clock(t);
    const { record, recent } = createHistory();
    record(status());
    tick(12000);
    record(
      status(
        row("fresh", "completed", 1, 4000),
        row("failed", "failed", 1, 3500),
        row("pending", "approval", 2, 2500),
        row("old", "completed", 1, -10000),
        row("restored", "completed", 5, 6000),
        row("future", "input", 1, 30000),
        row("missing-run", "completed", 0, 3000),
        row("pending-old", "approval", 1, -1000),
      ),
    );
    NodeAssert.deepEqual(
      recent().map((x) => x.threadId),
      ["fresh", "failed", "pending"],
    );
  },
);

NodeTest.test(
  "a member finishing is not a team completion, but actionable changes are retained",
  (t) => {
    const tick = clock(t);
    const { record, recent } = createHistory();
    const team = (phase) =>
      status(
        row("thread:room:a", phase),
        row("thread:wf:a", phase),
        row("thread:swarm:a", phase),
        { ...row("member", phase), groupKind: "room" },
        { ...row("child", phase), parentId: "parent" },
      );
    record(team("running"));
    tick(12000);
    record(team("completed"));
    NodeAssert.deepEqual(recent(), []);
    tick(24000);
    record(
      status(
        row("thread:room:a", "failed", 2, 13000),
        row("thread:wf:a", "input", 2, 14000),
        row("thread:swarm:a", "approval", 2, 15000),
      ),
    );
    NodeAssert.deepEqual(
      recent().map((x) => [x.phase, x.groupKind]),
      [
        ["failed", "room"],
        ["input", "wf"],
        ["approval", "swarm"],
      ],
    );
  },
);

NodeTest.test(
  "no completions on cancellation, title edits or reappearance of the same settled turn",
  (t) => {
    const tick = clock(t);
    const { record, recent } = createHistory();
    record(status(row("a", "completed"), row("b", "queued"), row("c", "running")));
    tick(12000);
    record(status(row("a", "running", 1, 9000), row("b", "stopped"), row("c", "idle")));
    tick(24000);
    record(
      status(
        row("a", "completed", 1, 15000),
        row("b", "completed", 1, 17000),
        row("c", "completed", 1, 20000),
      ),
    );
    NodeAssert.deepEqual(recent(), []);
  },
);

NodeTest.test(
  "missing snapshots leave the baseline unchanged and a new environment starts clean",
  (t) => {
    const tick = clock(t);
    const { record, recent } = createHistory();
    record(status(row("a", "queued")));
    tick(12000);
    record(null);
    record({ threads: "error" });
    record(status(row("a", "failed")));
    NodeAssert.equal(recent().length, 1);
    record({ environmentId: "other", threads: [row("a", "approval")] });
    NodeAssert.deepEqual(recent(), []);
    NodeAssert.deepEqual(createHistory().recent(), []);
  },
);

NodeTest.test("preserves at most 80 newest events and expires them on read at 24 hours", (t) => {
  const tick = clock(t);
  const { record, recent } = createHistory();
  record(status(row("a", "completed")));
  for (let i = 1; i <= 100; i++) {
    tick(i * 12000);
    record(status(row("a", "completed", i + 1, i * 12000)));
  }
  NodeAssert.equal(recent().length, 80);
  NodeAssert.equal(recent()[0].at, start + 100 * 12000);
  NodeAssert.equal(recent().at(-1).at, start + 21 * 12000);
  tick(24 * 3600000 + 99 * 12000);
  NodeAssert.equal(recent().length, 1);
  tick(24 * 3600000 + 100 * 12000);
  NodeAssert.deepEqual(recent(), []);
});

NodeTest.test(
  "room history targets one whole-room deep link, not member turns, including very short rounds",
  (t) => {
    const tick = clock(t);
    const { record, recent } = createHistory();
    const room = (phase, turn, when) =>
      status({
        ...row("room:room-alpha", phase, turn, when),
        groupKind: "room",
        roomId: "room-alpha",
        title: "private",
        artifactThreadId: "private",
      });
    record(room("idle", 0, 0));
    tick(2000);
    record(room("completed", 1, 1500));
    tick(4000);
    record(room("completed", 1, 3500));
    tick(6000);
    record(room("running", 3, 5500));
    tick(8000);
    record(room("approval", 3, 7200));
    tick(10000);
    record(room("completed", 3, 9000));
    tick(12000);
    record(room("completed", 5, 11000));
    NodeAssert.deepEqual(
      recent(),
      [
        [12000, "completed"],
        [10000, "completed"],
        [8000, "approval"],
        [2000, "completed"],
      ].map(([offset, phase]) => ({
        threadId: "room:room-alpha",
        phase,
        at: start + offset,
        groupKind: "room",
        roomId: "room-alpha",
      })),
    );
  },
);
