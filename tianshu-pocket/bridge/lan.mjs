import * as NodeOS from "node:os";
import * as NodeNet from "node:net";

const privatePrefix = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
const number = (ip) => ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0);
const maskOk = (mask) => {
  if (!NodeNet.isIPv4(mask)) return false;
  const bits = (number(mask) >>> 0).toString(2);
  return /^1{8,32}0*$/.test(bits) && bits.length === 32;
};

// Retain the working adapter if more than one is connected. Never bind on
// wildcard, VPN, bridge, public or link-local addresses.
export function selectLan(interfaces, preferred) {
  const items = Object.entries(interfaces)
    .filter(([name]) => /^en\d+$/.test(name))
    .sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)))
    .flatMap(([, items]) => items || [])
    .filter(
      (x) =>
        x.family === "IPv4" &&
        !x.internal &&
        NodeNet.isIPv4(x.address) &&
        privatePrefix.test(x.address) &&
        maskOk(x.netmask),
    );
  return items.find((x) => x.address === preferred) ?? items[0];
}

export function createLan({
  test = false,
  port,
  listen,
  onChange = () => {},
  interfaces = NodeOS.networkInterfaces,
}) {
  let current,
    inFlight,
    timer,
    stopped = false;
  const host = () => (current ? current.nic.address + ":" + port : "");
  const direct = () => (current ? "https://" + (test ? "10.0.2.2:" + port : host()) : "");
  function close(item) {
    if (!item) return;
    item.server.close();
    item.server.closeAllConnections?.();
    // closeAllConnections deliberately excludes upgraded sockets; only
    // destroy this LAN listener's raw sockets. Relay sessions are separate.
    for (const socket of item.sockets) socket.destroy();
    item.sockets.clear();
  }
  function detach() {
    const previous = current;
    current = undefined;
    close(previous);
    if (previous && !stopped) onChange("");
  }
  async function bind() {
    if (stopped) return;
    let next;
    try {
      next = test
        ? { address: "127.0.0.1", netmask: "255.0.0.0" }
        : selectLan(interfaces(), current?.nic.address);
    } catch {
      return;
    }
    if (current && current.nic.address === next?.address && current.nic.netmask === next.netmask)
      return;
    detach();
    if (!next || stopped) return;
    // EADDRNOTAVAIL during DHCP transitions is normal. The timer keeps
    // checking even if launch precedes the network or an address is busy.
    let server;
    try {
      server = await listen(next.address);
    } catch {
      return;
    }
    const item = { nic: next, server, sockets: new Set() };
    if (stopped) {
      close(item);
      return;
    }
    current = item;
    server.on("connection", (socket) => {
      if (item !== current) {
        socket.destroy();
        return;
      }
      item.sockets.add(socket);
      socket.once("close", () => item.sockets.delete(socket));
    });
    server.once("error", () => {
      if (current === item) detach();
    });
    server.once("close", () => {
      if (current !== item) return;
      current = undefined;
      onChange("");
    });
    onChange(direct());
  }
  function refresh() {
    if (!inFlight)
      inFlight = bind().finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }
  return {
    start() {
      if (!stopped && !timer && !test) timer = setInterval(refresh, 4000).unref();
      return refresh();
    },
    refresh,
    stop() {
      stopped = true;
      clearInterval(timer);
      detach();
    },
    accepts(requestHost, remoteAddress) {
      if (!current || !NodeNet.isIPv4(remoteAddress)) return false;
      if (test)
        return (
          remoteAddress === "127.0.0.1" &&
          [host(), "localhost:" + port, "10.0.2.2:" + port].includes(requestHost)
        );
      if (requestHost !== host() || !privatePrefix.test(remoteAddress)) return false;
      const mask = number(current.nic.netmask);
      return (number(current.nic.address) & mask) === (number(remoteAddress) & mask);
    },
    get ip() {
      return current?.nic.address || "";
    },
    get server() {
      return current?.server;
    },
    get host() {
      return host();
    },
    get direct() {
      return direct();
    },
  };
}
