import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createTunnel } from "./tunnel.mjs";

const endpoint = "relay.example.invalid:8443";
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}
function fixture(t, probe = async () => true) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const jobs = [],
    changes = [];
  function launch() {
    const child = new NodeEvents.EventEmitter();
    child.stdin = new NodeEvents.EventEmitter();
    child.stdin.end = () => {
      child.ended = true;
    };
    child.stdout = new NodeEvents.EventEmitter();
    child.kill = () => {
      child.terminated = true;
    };
    child.ready = () => {
      child.stdout.emit("data", Buffer.from("REA"));
      child.stdout.emit("data", Buffer.from("DY\n"));
    };
    child.close = () => child.emit("close", 1);
    jobs.push(child);
    return child;
  }
  const tunnel = createTunnel({ file: "fixture", launch, probe, onChange: (v) => changes.push(v) });
  t.after(() => tunnel.stop());
  return {
    jobs,
    tunnel,
    changes,
    step: async (n) => {
      t.mock.timers.tick(n);
      await flush();
    },
  };
}

NodeTest.test(
  "reassembles readiness, verifies public reachability and never launches duplicate sessions",
  async (t) => {
    const { jobs, tunnel, changes, step } = fixture(t);
    NodeAssert.throws(() => tunnel.start("https://bad/"));
    tunnel.start(endpoint);
    tunnel.start(endpoint);
    NodeAssert.equal(jobs.length, 1);
    const child = jobs[0];
    NodeAssert.equal(tunnel.ready, false);
    child.ready();
    await flush();
    NodeAssert.equal(tunnel.ready, true);
    child.close();
    NodeAssert.equal(tunnel.ready, false);
    await step(999);
    NodeAssert.equal(jobs.length, 1);
    await step(1);
    NodeAssert.equal(jobs.length, 2);
    child.ready();
    child.close();
    NodeAssert.equal(tunnel.ready, false);
    jobs[1].ready();
    await flush();
    tunnel.stop();
    NodeAssert.equal(jobs[1].ended, true);
    jobs[1].close();
    await step(50000);
    NodeAssert.equal(jobs.length, 2);
    NodeAssert.deepEqual(changes, [true, false, true, false]);
  },
);

NodeTest.test(
  "rapid SSH startup failures back off, successful check resets next delay",
  async (t) => {
    const { jobs, tunnel, step } = fixture(t);
    tunnel.start(endpoint);
    for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
      const count = jobs.length;
      jobs.at(-1).close();
      await step(delay - 1);
      NodeAssert.equal(jobs.length, count);
      await step(1);
      NodeAssert.equal(jobs.length, count + 1);
    }
    jobs.at(-1).ready();
    await flush();
    NodeAssert.equal(tunnel.ready, true);
    const count = jobs.length;
    jobs.at(-1).close();
    await step(1000);
    NodeAssert.equal(jobs.length, count + 1);
    jobs.at(-1).close();
    tunnel.stop();
    await step(15000);
    NodeAssert.equal(jobs.length, count + 1);
  },
);

NodeTest.test(
  "abandoned handshake times out, closes gracefully first, supervises only the owned process",
  async (t) => {
    const { jobs, tunnel, step } = fixture(t);
    tunnel.start(endpoint);
    const child = jobs[0];
    await step(20000);
    NodeAssert.ok(child.ended);
    NodeAssert.ok(!child.terminated);
    await step(2500);
    NodeAssert.ok(child.terminated);
    child.close();
    await step(1000);
    NodeAssert.equal(jobs.length, 2);
  },
);

NodeTest.test(
  "three failed probes after success restart a stalled session; one lost probe never does",
  async (t) => {
    let up = true;
    const { jobs, tunnel, step } = fixture(t, async () => up);
    tunnel.start(endpoint);
    jobs[0].ready();
    await flush();
    up = false;
    await step(25000);
    NodeAssert.ok(tunnel.ready);
    await step(6000);
    NodeAssert.ok(!tunnel.ready);
    await step(6000);
    NodeAssert.ok(jobs[0].ended);
    jobs[0].close();
    await step(1000);
    NodeAssert.equal(jobs.length, 2);
  },
);

NodeTest.test(
  "no self-access to the public endpoint does not flap a working phone route",
  async (t) => {
    const { jobs, tunnel, step } = fixture(t, async () => false);
    tunnel.start(endpoint);
    jobs[0].ready();
    await flush();
    await step(6000);
    await step(6000);
    NodeAssert.equal(tunnel.ready, false);
    NodeAssert.ok(!jobs[0].ended);
    for (let i = 0; i < 9; i++) {
      tunnel.observed();
      await step(25000);
    }
    NodeAssert.equal(tunnel.ready, true);
    await step(25000);
    await step(6000);
    await step(6000);
    NodeAssert.equal(tunnel.ready, false);
    NodeAssert.ok(!jobs[0].ended);
    NodeAssert.equal(jobs.length, 1);
  },
);

NodeTest.test(
  "stopping while a probe is in flight cancels it and ignores stale results",
  async (t) => {
    let done, signal;
    const { jobs, tunnel, step } = fixture(
      t,
      (_, __, request) =>
        new Promise((resolve) => {
          signal = request;
          done = resolve;
        }),
    );
    tunnel.start(endpoint);
    jobs[0].ready();
    tunnel.stop();
    NodeAssert.ok(signal.aborted);
    done(true);
    await flush();
    NodeAssert.equal(tunnel.ready, false);
    jobs[0].close();
    await step(50000);
    NodeAssert.equal(jobs.length, 1);
  },
);

NodeTest.test("relay lease heartbeats stop with their owning tunnel", async (t) => {
  const { jobs, tunnel, step } = fixture(t);
  tunnel.start(endpoint);
  const child = jobs[0],
    sent = [];
  child.stdin.writable = true;
  child.stdin.write = (value) => {
    sent.push(value);
    return true;
  };
  child.stdout.emit("data", Buffer.from("LEASE_READY\n"));
  child.ready();
  await step(15000);
  NodeAssert.deepEqual(sent, [".", "."]);
  tunnel.stop();
  await step(30000);
  NodeAssert.equal(sent.length, 2);
});

NodeTest.test("a stalled first connection retries after the longer grace period", async (t) => {
  const { jobs, tunnel, step } = fixture(t, async () => false);
  tunnel.start(endpoint);
  jobs[0].ready();
  await flush();
  for (const ms of [6000, 6000, 25000, 25000, 25000]) await step(ms);
  NodeAssert.ok(jobs[0].ended);
});
