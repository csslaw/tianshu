import * as NodeChildProcess from "node:child_process";
import * as NodeHttps from "node:https";

// Exercise the complete managed route without a cookie or pairing code. The relay
// remains a blind forwarder; the paired Mac signs the TLS certificate. Never
// follow redirects or fall back to an unverified connection.
export function checkRelay(host, caPem, signal) {
  return new Promise((resolve) => {
    const req = NodeHttps.get(
      new URL("https://" + host + "/pocket/health"),
      {
        ca: caPem,
        rejectUnauthorized: true,
        agent: false,
        headers: { host, accept: "application/json", "cache-control": "no-store" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          !/^application\/json(?:;|$)/i.test(res.headers["content-type"] || "")
        ) {
          res.destroy();
          resolve(false);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (part) => {
          body += part;
          if (body.length > 2048) {
            res.destroy();
            resolve(false);
          }
        });
        res.once("end", () => {
          try {
            resolve(JSON.parse(body)?.ok === true);
          } catch {
            resolve(false);
          }
        });
        res.once("close", () => resolve(false));
        res.once("error", () => resolve(false));
      },
    );
    req.once("error", () => resolve(false));
  });
}

const launchSSH = (file) =>
  NodeChildProcess.spawn("/bin/bash", [file], { stdio: ["pipe", "pipe", "ignore"] });
const backoff = [1000, 2000, 4000, 8000, 15000];

export function createTunnel({
  file,
  caPem,
  onChange = () => {},
  launch = launchSSH,
  probe = checkRelay,
}) {
  let target = "",
    current,
    retry,
    failures = 0,
    online = false;
  function report(value) {
    if (online === value) return;
    online = value;
    onChange(value);
  }
  function later() {
    if (!target || current || retry) return;
    retry = setTimeout(
      () => {
        retry = undefined;
        connect();
      },
      backoff[Math.min(failures++, backoff.length - 1)],
    );
  }
  function dispose(item) {
    clearTimeout(item.deadline);
    clearTimeout(item.health);
    item.request?.abort();
    report(false);
  }
  function retire(item) {
    if (current !== item || item.stopping) return;
    item.stopping = true;
    dispose(item);
    // EOF is the remote relay's stop signal. A stalled owned SSH process
    // may not notice EOF, e.g. when the laptop moves to a different network.
    item.child.stdin?.end();
    item.deadline = setTimeout(() => {
      if (current === item) item.child.kill("SIGTERM");
    }, 2500);
  }
  function verified(item) {
    failures = 0;
    item.misses = 0;
    report(true);
  }
  async function heartbeat(item) {
    if (current !== item || item.stopping) return;
    const observed = item.observed;
    item.request = new AbortController();
    let ok = false;
    try {
      ok = await probe(item.host, caPem, item.request.signal);
    } catch {}
    if (current !== item || item.stopping) return;
    item.request = undefined;
    // An authenticated phone request is stronger evidence than our own
    // reachability test (some networks cannot access their public address).
    if (ok) item.selfReachable = true;
    if (ok || item.observed !== observed || Date.now() - item.lastSeen < 45000) {
      verified(item);
    } else {
      if (++item.misses >= 2) report(false);
      // A silent phone on a network that never supported a local round trip
      // is not evidence of broken SSH. In that case SSH's own keepalive wins.
      if (item.misses >= 3 && item.selfReachable) {
        retire(item);
        return;
      }
    }
    item.health = setTimeout(
      () => heartbeat(item),
      item.misses > 0 && item.misses < 3 ? 6000 : 25000,
    );
  }
  function connect() {
    if (!target || current) return;
    let child;
    try {
      child = launch(file);
    } catch {
      later();
      return;
    }
    const item = (current = {
      child,
      host: target,
      stopping: false,
      started: false,
      observed: 0,
      lastSeen: -Infinity,
      selfReachable: false,
      misses: 0,
    });
    function closed() {
      if (current !== item) return;
      dispose(item);
      current = undefined;
      if (target) later();
    }
    child.once("close", closed);
    child.on("error", () => {
      if (!child.pid) closed();
      else retire(item);
    });
    child.stdin?.on("error", () => {});
    child.stdout?.on("error", () => retire(item));
    let buffer = "";
    // Read a whole line. Pipes can split READY across arbitrary buffers.
    child.stdout?.on("data", (bytes) => {
      if (current !== item || item.stopping || item.started) return;
      buffer += bytes.toString("utf8");
      if (!/(?:^|\n)READY\r?\n/.test(buffer)) {
        buffer = buffer.slice(-80);
        return;
      }
      item.started = true;
      clearTimeout(item.deadline);
      heartbeat(item);
    });
    item.deadline = setTimeout(() => retire(item), 20000);
  }
  return {
    start(host) {
      const url = new URL("https://" + host);
      if (
        !host ||
        url.host !== host ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      )
        throw Error("中转地址格式错误。");
      if (host === target) return;
      target = host;
      failures = 0;
      clearTimeout(retry);
      retry = undefined;
      if (current) retire(current);
      else connect();
    },
    observed() {
      if (!target || !current || current.stopping) return;
      current.observed++;
      current.lastSeen = Date.now();
      verified(current);
    },
    stop() {
      target = "";
      failures = 0;
      clearTimeout(retry);
      retry = undefined;
      if (current) retire(current);
    },
    get ready() {
      return online;
    },
  };
}
