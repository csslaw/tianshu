import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  DAY,
  IDLE,
  secret,
  seal,
  open,
  permits,
  issue,
  matches,
  naturalExpiry,
  save,
  load,
} from "./trust.mjs";
const d = { label: "android", cookie: "test-secret", expires: 31 * DAY };
NodeTest.test(
  "only the paired Android secret unlocks the desktop cookie, for its environment",
  () => {
    const key = secret(),
      r = seal(key, "home", d, DAY);
    NodeAssert.ok(!JSON.stringify(r).includes(d.cookie));
    NodeAssert.ok(!JSON.stringify(r).includes(key));
    NodeAssert.ok(!matches(r, secret()));
    NodeAssert.throws(() => open(r, secret(), "home", DAY));
    NodeAssert.throws(() => open(r, key, "other", DAY));
    NodeAssert.equal(open(r, key, "home", 2 * DAY), d.cookie);
    NodeAssert.throws(() => open({ ...r, expires: r.expires + 1 }, key, "home", DAY));
  },
);
NodeTest.test("90 day inactivity is a rolling limit with an exact cutoff", () => {
  const key = secret(),
    r = seal(key, "home", d, DAY);
  NodeAssert.equal(open(r, key, "home", DAY + IDLE - 1), d.cookie);
  NodeAssert.throws(() => open(r, key, "home", DAY + IDLE));
  const active = seal(key, "home", d, 80 * DAY);
  NodeAssert.equal(open(active, key, "home", 110 * DAY), d.cookie);
});
NodeTest.test(
  "short tokens overlap briefly, cannot outlive the desktop session or device trust",
  () => {
    const s = { cookie: d.cookie, desktop: d, expires: 91 * DAY };
    const first = issue(s, DAY),
      next = issue(s, DAY + 1600000);
    NodeAssert.notEqual(first, next);
    NodeAssert.ok(permits(s, first, DAY + 1600000));
    NodeAssert.ok(!permits(s, first, DAY + 1800000));
    NodeAssert.ok(permits(s, next, DAY + 1800000));
    NodeAssert.ok(!permits({ ...s, expires: DAY }, next, DAY + 1800000));
    NodeAssert.ok(!permits({ ...s, desktop: { expires: DAY } }, next, DAY + 1800000));
  },
);

NodeTest.test("renew only the original unrevoked expired desktop session", () => {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pocket-renew-"));
  NodeFS.mkdirSync(NodePath.join(base, "userdata"));
  const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"));
  try {
    db.exec(
      "CREATE TABLE auth_sessions(client_label TEXT, method TEXT, expires_at TEXT, revoked_at TEXT)",
    );
    const put = db.prepare(
      "INSERT INTO auth_sessions VALUES(?, 'browser-session-cookie', ?, NULL)",
    );
    NodeAssert.ok(!naturalExpiry(base, d, 32 * DAY));
    put.run(d.label, new Date(d.expires).toISOString());
    NodeAssert.ok(!naturalExpiry(base, d, 29 * DAY));
    NodeAssert.ok(naturalExpiry(base, d, 32 * DAY));
    NodeAssert.ok(!naturalExpiry(base, { ...d, expires: d.expires - 1 }, 32 * DAY));
    db.exec("UPDATE auth_sessions SET revoked_at='revoked'");
    NodeAssert.ok(!naturalExpiry(base, d, 32 * DAY));
    put.run(d.label, new Date(d.expires).toISOString());
    NodeAssert.ok(!naturalExpiry(base, d, 32 * DAY));
  } finally {
    db.close();
  }
});
NodeTest.test("persist only a sealed record and clear trust on unpair", () => {
  const file = NodePath.join(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pocket-record-")),
    "trusted.json",
  );
  const key = secret(),
    record = seal(key, "home", d);
  save(file, record);
  NodeAssert.equal(NodeFS.statSync(file).mode & 0o077, 0);
  NodeAssert.equal(open(load(file), key, "home"), d.cookie);
  save(file, null);
  NodeAssert.ok(!load(file));
});
