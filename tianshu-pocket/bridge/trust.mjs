import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
export const DAY = 86400000;
const digest = (value) => NodeCrypto.createHash("sha256").update(value).digest();
export const secret = () => NodeCrypto.randomBytes(32).toString("base64url");
export function matches(record, key) {
  return (
    !!record &&
    typeof key === "string" &&
    /^[\w-]{43}$/.test(key) &&
    NodeCrypto.timingSafeEqual(digest(key), Buffer.from(record.id, "hex"))
  );
}
const aad = (r) =>
  Buffer.from(JSON.stringify([r.id, r.env, r.desktop.label, r.desktop.expires, r.expires]));
export function seal(key, env, desktop) {
  const iv = NodeCrypto.randomBytes(12);
  const r = {
    id: digest(key).toString("hex"),
    env,
    desktop: { label: desktop.label, expires: desktop.expires },
    expires: null,
  };
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
  cipher.setAAD(aad(r));
  r.box = Buffer.concat([
    iv,
    cipher.update(desktop.cookie, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
  return r;
}
export function open(r, key, env, now = Date.now()) {
  if (!matches(r, key) || env !== r.env || (r.expires !== null && !(r.expires > now)))
    throw Error("无有效配对");
  const b = Buffer.from(r.box, "base64");
  if (b.length < 28) throw Error("无有效配对");
  const decipher = NodeCrypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64url"),
    b.subarray(0, 12),
  );
  decipher.setAAD(aad(r));
  decipher.setAuthTag(b.subarray(-16));
  return Buffer.concat([decipher.update(b.subarray(12, -16)), decipher.final()]).toString();
}
export function save(file, record) {
  const tmp = file + "." + secret();
  NodeFS.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: "wx", flush: true });
  NodeFS.renameSync(tmp, file);
}
export function load(file) {
  if (!NodeFS.existsSync(file)) return;
  const r = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  if (r === null) return;
  if (
    !/^[a-f0-9]{64}$/.test(r.id) ||
    typeof r.env !== "string" ||
    !r.env ||
    typeof r.box !== "string" ||
    !r.box ||
    (r.expires !== null && !Number.isSafeInteger(r.expires)) ||
    !r.desktop?.label ||
    !Number.isSafeInteger(r.desktop.expires)
  )
    throw Error("设备记录损坏");
  return r;
}
export function restore(file, environment) {
  try {
    const record = load(file);
    if (!record) return { record: undefined, reason: "none" };
    if (record.env !== environment) {
      save(file, null);
      return { record: undefined, reason: "env_mismatch" };
    }
    return { record, reason: "ok" };
  } catch {
    try {
      save(file, null);
    } catch {}
    return { record: undefined, reason: "corrupt" };
  }
}
// Legacy 0.4.0/0.5.0 upgrade only: verify an expired browser-session-cookie was never revoked.
export function naturalExpiry(base, desktop, now = Date.now()) {
  if (now < desktop.expires) return false;
  const db = new NodeSqlite.DatabaseSync(base + "/userdata/statev2.sqlite", {
    readOnly: true,
    timeout: 2000,
  });
  try {
    const rows = db
      .prepare(
        "SELECT expires_at,revoked_at FROM auth_sessions WHERE client_label=? AND method='browser-session-cookie' LIMIT 2",
      )
      .all(desktop.label);
    return (
      rows.length === 1 &&
      rows[0].revoked_at === null &&
      Date.parse(rows[0].expires_at) === desktop.expires
    );
  } finally {
    db.close();
  }
}
export function issue(s, now = Date.now()) {
  if (!s.token || s.until - now < 300000) {
    s.previous = s.token;
    s.previousUntil = s.until;
    s.token = secret();
    s.until = now + 1800000;
  }
  return s.token;
}
export function permits(s, value, now = Date.now()) {
  if (
    !s?.cookie ||
    (s.expires != null && now >= s.expires) ||
    now >= s.desktop.expires ||
    !value ||
    !/^[\w-]{43}$/.test(value)
  )
    return false;
  return [
    [s.token, s.until],
    [s.previous, s.previousUntil],
  ].some(
    ([token, until]) =>
      token && until > now && NodeCrypto.timingSafeEqual(Buffer.from(token), Buffer.from(value)),
  );
}
