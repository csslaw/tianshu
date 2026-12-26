import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createLan, selectLan } from "./lan.mjs";

const nic = (address, netmask = "255.255.255.0") => ({
  address,
  netmask,
  family: "IPv4",
  internal: false,
});
function mockServer() {
  const emitter = new NodeEvents.EventEmitter();
  emitter.close = () => {
    emitter.closed = true;
    emitter.emit("close");
  };
  emitter.closeAllConnections = () => {
    emitter.drained = true;
  };
  return emitter;
}

NodeTest.test(
  "interface discovery excludes virtual, VPN, public and bad masks, preserving active adapter",
  () => {
    const base = {
      bridge1: [nic("192.168.2.7")],
      utun0: [nic("10.8.1.1")],
      en0: [
        nic("198.51.100.11"),
        nic("127.0.0.1"),
        nic("172.15.0.9"),
        nic("172.32.0.9"),
        nic("10.1.1.1", "0.0.0.0"),
        nic("10.1.1.1", "255.0.255.0"),
        nic("169.254.4.4"),
        { ...nic("192.168.1.1"), internal: true },
      ],
    };
    NodeAssert.equal(selectLan(base), undefined);
    const both = { ...base, en2: [nic("172.18.0.2")], en12: [nic("10.11.1.7")] };
    NodeAssert.equal(selectLan(both).address, "172.18.0.2");
    NodeAssert.equal(selectLan(both, "10.11.1.7").address, "10.11.1.7");
  },
);

NodeTest.test(
  "offline start, DHCP change and network recovery rotate only the LAN listener",
  async (t) => {
    let network = {};
    const servers = [],
      changes = [];
    const lan = createLan({
      port: 43773,
      interfaces: () => network,
      listen: async (ip) => {
        const server = mockServer();
        servers.push([ip, server]);
        return server;
      },
      onChange: (d) => changes.push(d),
    });
    t.after(() => lan.stop());
    await lan.start();
    NodeAssert.equal(lan.direct, "");
    NodeAssert.equal(lan.accepts("", "192.168.1.2"), false);
    network = { en0: [nic("192.168.1.9")] };
    await lan.refresh();
    NodeAssert.equal(lan.host, "192.168.1.9:43773");
    NodeAssert.ok(lan.accepts(lan.host, "192.168.1.34"));
    NodeAssert.ok(!lan.accepts(lan.host, "192.168.2.34"));
    NodeAssert.ok(!lan.accepts("localhost:43773", "192.168.1.34"));
    NodeAssert.ok(!lan.accepts(lan.host, "127.0.0.1"));
    const prior = lan.server;
    const socket = new NodeEvents.EventEmitter();
    socket.destroy = () => {
      socket.destroyed = true;
    };
    prior.emit("connection", socket);
    await lan.refresh();
    NodeAssert.equal(lan.server, prior);
    network = { en0: [nic("192.168.2.8")] };
    await lan.refresh();
    NodeAssert.ok(prior.closed && prior.drained && socket.destroyed);
    NodeAssert.equal(lan.ip, "192.168.2.8");
    NodeAssert.equal(servers.length, 2);
    NodeAssert.ok(!lan.accepts("192.168.1.9:43773", "192.168.2.18"));
    network = {};
    await lan.refresh();
    NodeAssert.equal(lan.direct, "");
    NodeAssert.ok(servers[1][1].closed);
    network = { en4: [nic("10.1.2.8", "255.255.0.0")] };
    await lan.refresh();
    NodeAssert.ok(lan.accepts(lan.host, "10.1.10.14"));
    NodeAssert.deepEqual(changes, [
      "https://192.168.1.9:43773",
      "",
      "https://192.168.2.8:43773",
      "",
      "https://10.1.2.8:43773",
    ]);
    lan.stop();
    NodeAssert.ok(servers[2][1].closed);
    await lan.refresh();
    NodeAssert.equal(servers.length, 3);
  },
);

NodeTest.test(
  "busy listener retries, concurrent refreshes coalesce, no late listener survives stop",
  async () => {
    let done,
      attempts = 0;
    const item = mockServer();
    const lan = createLan({
      port: 43773,
      interfaces: () => ({ en0: [nic("10.1.2.3")] }),
      listen: () => {
        attempts++;
        if (attempts === 1) throw Error("busy");
        return new Promise((resolve) => {
          done = resolve;
        });
      },
    });
    await lan.start();
    NodeAssert.equal(lan.direct, "");
    const a = lan.refresh(),
      b = lan.refresh();
    NodeAssert.equal(a, b);
    NodeAssert.equal(attempts, 2);
    lan.stop();
    done(item);
    await a;
    NodeAssert.ok(item.closed);
    NodeAssert.equal(lan.direct, "");
  },
);

NodeTest.test(
  "test adapter only binds loopback, allowing the emulator alias to reach the fixture",
  async () => {
    const lan = createLan({
      test: true,
      port: 43916,
      listen: async (host) => {
        NodeAssert.equal(host, "127.0.0.1");
        return mockServer();
      },
    });
    await lan.start();
    NodeAssert.equal(lan.direct, "https://10.0.2.2:43916");
    NodeAssert.ok(lan.accepts("10.0.2.2:43916", "127.0.0.1"));
    NodeAssert.ok(!lan.accepts("10.0.2.2:43916", "192.168.1.1"));
    lan.stop();
  },
);
