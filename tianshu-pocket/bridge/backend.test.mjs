import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { desktopHome, homeId, liveBackend } from "./backend.mjs";
import { availablePanel } from "./profile.mjs";
import { resumeDesktop, revokeDesktop } from "./session.mjs";

function temporaryHome(t) {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pocket home "));
  t.after(() => NodeFS.rmSync(base, { recursive: true, force: true }));
  return base;
}

NodeTest.test(
  "session management uses the CLI installed in the selected desktop home",
  async (t) => {
    const base = temporaryHome(t);
    NodeFS.mkdirSync(NodePath.join(base, "bin"));
    NodeFS.writeFileSync(
      NodePath.join(base, "bin", "t3"),
      '#!/bin/sh\ntest "$1" = auth && test "$5" = --base-dir && test "$6" = "$T3CODE_HOME" && echo "[]"\n',
      { mode: 0o700 },
    );
    NodeAssert.equal(
      await revokeDesktop(base, { label: "天枢随行 · Android 000000000000", expires: 0 }),
      true,
    );
  },
);

NodeTest.test("follow the selected desktop across restarts without guessing a port", (t) => {
  const base = temporaryHome(t);
  NodeFS.mkdirSync(NodePath.join(base, "userdata"));
  const file = NodePath.join(base, "userdata", "server-runtime.json");
  const save = (port, pid = process.pid) =>
    NodeFS.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        pid,
        port,
        origin: "http://example.invalid:3773",
      }),
    );
  NodeAssert.throws(() => liveBackend(base)());
  for (const port of [0, -1, 65536, "3774", 3774.5]) {
    save(port);
    NodeAssert.throws(() => liveBackend(base)());
  }
  let active = 101;
  t.mock.method(process, "kill", (pid, signal) => {
    NodeAssert.equal(signal, 0);
    if (pid !== active) throw Object.assign(Error(), { code: "ESRCH" });
    return true;
  });
  save(3774, active);
  NodeAssert.throws(() => liveBackend(base, 3773)());
  const backend = liveBackend(base, 3774);
  NodeAssert.equal(backend().origin, "http://127.0.0.1:3774");
  active = 102;
  NodeAssert.throws(() => backend());
  save(48333, active);
  NodeAssert.equal(backend().port, 48333);
  NodeAssert.equal(backend().origin, "http://127.0.0.1:48333");
});

NodeTest.test("a running panel belongs only to its desktop home", async (t) => {
  const base = temporaryHome(t);
  const file = NodePath.join(base, "panel.url");
  const url = "http://127.0.0.1:43775/#" + "a".repeat(43);
  let state = { paired: false, homeId: homeId(desktopHome) };
  t.mock.method(globalThis, "fetch", async () => Response.json(state));
  NodeAssert.equal(await availablePanel(file), null);
  NodeFS.writeFileSync(file, url);
  NodeAssert.equal(await availablePanel(file), url);
  state = { paired: true, homeId: homeId(base) };
  await NodeAssert.rejects(availablePanel(file), { code: "OTHER_HOME" });
  state = { paired: false };
  await NodeAssert.rejects(availablePanel(file), { code: "OTHER_HOME" });
});

NodeTest.test("reconnect only reuses an existing grant on its original environment", async (t) => {
  const origin = "http://127.0.0.1:49213";
  const desktop = { environmentId: "home-a", cookie: "t3_session_3773=example" };
  let environmentId = "home-b";
  let authenticated = true;
  let received;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    NodeAssert.equal(options.redirect === "manual" || options.redirect === "error", true);
    if (url === origin + "/.well-known/t3/environment") {
      NodeAssert.equal(options.headers?.cookie, undefined);
      return Response.json({ environmentId, orchestrationProtocolVersion: 2 });
    }
    NodeAssert.equal(url, origin + "/api/auth/session");
    received = options.headers?.cookie;
    return Response.json({
      authenticated: authenticated && !!received,
      auth: { sessionCookieName: "t3_session_49213" },
      sessionMethod: "browser-session-cookie",
      permissions: ["orchestration:read", "filesystem:read", "orchestration:operate"],
      expiresAt: "2100-01-01T00:00:00.000Z",
    });
  });
  await NodeAssert.rejects(resumeDesktop(origin, desktop));
  NodeAssert.equal(received, undefined);
  environmentId = desktop.environmentId;
  NodeAssert.equal(await resumeDesktop(origin, desktop), "t3_session_49213=example");
  NodeAssert.equal(received, "t3_session_49213=example");
  authenticated = false;
  await NodeAssert.rejects(resumeDesktop(origin, desktop), { statusCode: 401 });
});

NodeTest.test(
  "permanent bearer grants revalidate without cookie lookup and reject revocation",
  async (t) => {
    const origin = "http://127.0.0.1:49214";
    const desktop = { environmentId: "home-b", cookie: "Bearer permanent-token" };
    let authenticated = true;
    let seenAuth;
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (url === origin + "/.well-known/t3/environment") {
        NodeAssert.equal(options.headers?.authorization, undefined);
        return Response.json({ environmentId: "home-b", orchestrationProtocolVersion: 2 });
      }
      NodeAssert.equal(url, origin + "/api/auth/session");
      seenAuth = options.headers?.authorization;
      NodeAssert.equal(options.headers?.cookie, undefined);
      return Response.json({
        authenticated: authenticated && seenAuth === desktop.cookie,
        sessionMethod: "bearer-access-token",
        permissions: ["orchestration:read", "filesystem:read", "orchestration:operate"],
        expiresAt: "2126-01-01T00:00:00.000Z",
      });
    });
    NodeAssert.equal(await resumeDesktop(origin, desktop), desktop.cookie);
    NodeAssert.equal(seenAuth, desktop.cookie);
    authenticated = false;
    await NodeAssert.rejects(resumeDesktop(origin, desktop), { statusCode: 401 });
  },
);
