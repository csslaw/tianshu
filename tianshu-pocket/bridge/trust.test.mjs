import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import {
  DAY,
  secret,
  seal,
  open,
  permits,
  issue,
  matches,
  naturalExpiry,
  save,
  load,
  restore,
} from "./trust.mjs";
const d = { label: "android", cookie: "Bearer test-secret", expires: 36500 * DAY };
NodeTest.test(
  "only the paired Android secret unlocks the desktop credential, for its environment",
  () => {
    const key = secret(),
      r = seal(key, "home", d);
    NodeAssert.equal(r.expires, null);
    NodeAssert.ok(!JSON.stringify(r).includes(d.cookie));
    NodeAssert.ok(!JSON.stringify(r).includes(key));
    NodeAssert.ok(!matches(r, secret()));
    NodeAssert.throws(() => open(r, secret(), "home", DAY));
    NodeAssert.throws(() => open(r, key, "other", DAY));
    NodeAssert.equal(open(r, key, "home", 1000 * DAY), d.cookie);
    NodeAssert.throws(() => open({ ...r, expires: 90 * DAY }, key, "home", DAY));
  },
);
NodeTest.test(
  "permanent trust never expires, while legacy finite records still enforce cutoff",
  () => {
    const key = secret(),
      r = seal(key, "home", d);
    NodeAssert.equal(open(r, key, "home", 3650 * DAY), d.cookie);
    // Build a legacy v4 record with a finite 90-day expiry bound in its AAD.
    const iv = NodeCrypto.randomBytes(12);
    const legacy = {
      id: NodeCrypto.createHash("sha256").update(key).digest("hex"),
      env: "home",
      desktop: { label: d.label, expires: d.expires },
      expires: 91 * DAY,
    };
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
    cipher.setAAD(
      Buffer.from(
        JSON.stringify([
          legacy.id,
          legacy.env,
          legacy.desktop.label,
          legacy.desktop.expires,
          legacy.expires,
        ]),
      ),
    );
    legacy.box = Buffer.concat([
      iv,
      cipher.update("t3_session=legacy", "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
    NodeAssert.equal(open(legacy, key, "home", 91 * DAY - 1), "t3_session=legacy");
    NodeAssert.throws(() => open(legacy, key, "home", 91 * DAY));
  },
);
NodeTest.test(
  "short tokens overlap briefly, work with permanent trust, and cannot outlive desktop session",
  () => {
    const s = { cookie: d.cookie, desktop: d, expires: null };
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

NodeTest.test("renew only the original unrevoked expired legacy browser session", () => {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pocket-renew-"));
  NodeFS.mkdirSync(NodePath.join(base, "userdata"));
  const legacyDesktop = { label: "android", cookie: "t3_session=old", expires: 31 * DAY };
  const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"));
  try {
    db.exec(
      "CREATE TABLE auth_sessions(client_label TEXT, method TEXT, expires_at TEXT, revoked_at TEXT)",
    );
    const put = db.prepare(
      "INSERT INTO auth_sessions VALUES(?, 'browser-session-cookie', ?, NULL)",
    );
    NodeAssert.ok(!naturalExpiry(base, legacyDesktop, 32 * DAY));
    put.run(legacyDesktop.label, new Date(legacyDesktop.expires).toISOString());
    NodeAssert.ok(!naturalExpiry(base, legacyDesktop, 29 * DAY));
    NodeAssert.ok(naturalExpiry(base, legacyDesktop, 32 * DAY));
    NodeAssert.ok(
      !naturalExpiry(base, { ...legacyDesktop, expires: legacyDesktop.expires - 1 }, 32 * DAY),
    );
    db.exec("UPDATE auth_sessions SET revoked_at='revoked'");
    NodeAssert.ok(!naturalExpiry(base, legacyDesktop, 32 * DAY));
    put.run(legacyDesktop.label, new Date(legacyDesktop.expires).toISOString());
    NodeAssert.ok(!naturalExpiry(base, legacyDesktop, 32 * DAY));
  } finally {
    db.close();
  }
});
NodeTest.test(
  "persist sealed record, clear on unpair, and recover from env mismatch or corruption",
  () => {
    const file = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pocket-record-")),
      "trusted.json",
    );
    const key = secret(),
      record = seal(key, "home", d);
    save(file, record);
    NodeAssert.equal(NodeFS.statSync(file).mode & 0o077, 0);
    NodeAssert.equal(open(load(file), key, "home"), d.cookie);
    NodeAssert.equal(restore(file, "home").reason, "ok");
    // Environment rebuild clears stale trust record instead of crashing startup.
    NodeAssert.deepEqual(restore(file, "rebuilt-env"), {
      record: undefined,
      reason: "env_mismatch",
    });
    NodeAssert.equal(load(file), undefined);
    // Corrupt JSON or truncated fields are cleared instead of crashing startup.
    NodeFS.writeFileSync(file, "{corrupt", { mode: 0o600 });
    NodeAssert.deepEqual(restore(file, "home"), { record: undefined, reason: "corrupt" });
    NodeAssert.equal(load(file), undefined);
    save(file, null);
    NodeAssert.ok(!load(file));
  },
);
