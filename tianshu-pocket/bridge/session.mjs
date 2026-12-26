import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const scopes = ["orchestration:read", "filesystem:read", "orchestration:operate"];
function checkScopes(obj, expected = scopes) {
  const permitted = obj.permissions ?? obj.scopes;
  return (
    Array.isArray(permitted) &&
    permitted.length === expected.length &&
    expected.every((x) => permitted.includes(x))
  );
}
async function cli(base, args) {
  const installed = NodeOS.homedir() + "/.tianshu/bin/t3",
    compiled = NodeOS.homedir() + "/dev/tianshu/apps/server/dist/bin.mjs";
  const bundled = !NodeFS.existsSync(compiled) && NodeFS.existsSync(installed);
  const { stdout } = await exec(
    bundled ? installed : process.execPath,
    [...(bundled ? [] : [compiled]), "auth", ...args, "--base-dir", base],
    { env: { ...process.env, T3CODE_HOME: base }, timeout: 10000, encoding: "utf8" },
  );
  return stdout;
}
export async function revokeDesktop(base, { label, expires }) {
  if (!/^天枢随行 · Android [\da-f]{12}$/.test(label)) return false;
  const rows = JSON.parse(await cli(base, ["session", "list", "--json"])).filter(
    (row) =>
      row.client?.label === label &&
      row.method === "browser-session-cookie" &&
      Date.parse(row.expiresAt) === expires,
  );
  if (rows.length === 0) return true;
  if (rows.length !== 1 || !rows[0].sessionId) return false;
  return (await cli(base, ["session", "revoke", rows[0].sessionId])).includes("Revoked session");
}
export async function connectDesktop(origin, base) {
  const check = await fetch(origin + "/.well-known/t3/environment", {
    signal: AbortSignal.timeout(4000),
    redirect: "error",
  });
  if (!check.ok || !(await check.json()).environmentId) throw Error("无法连接到天枢桌面服务");
  const label = "天枢随行 · Android " + NodeCrypto.randomBytes(6).toString("hex");
  const issued = JSON.parse(
    await cli(base, [
      "pairing",
      "create",
      "--ttl",
      "90s",
      "--label",
      label,
      "--json",
      ...scopes.flatMap((s) => ["--scope", s]),
    ]),
  );
  if (!issued.credential || !checkScopes(issued)) throw Error("授权范围与请求不匹配");
  const res = await fetch(origin + "/api/auth/browser-session", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "TianshuPocket/1.0 Android" },
    body: JSON.stringify({ credential: issued.credential }),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Error("无法完成电脑授权 (" + res.status + ")");
  const access = await res.json(),
    expires = Date.parse(access.expiresAt);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");
  if (!cookie || !access.authenticated || !checkScopes(access) || !(expires > Date.now())) {
    await revokeDesktop(base, { label, expires }).catch(() => false);
    throw Error("未取得预期的会话");
  }
  return { cookie, expires, label };
}
export async function validSession(origin, cookie) {
  const res = await fetch(origin + "/api/auth/session", {
    headers: { cookie },
    signal: AbortSignal.timeout(5000),
    redirect: "manual",
  });
  if ([401, 403].includes(res.status)) return false;
  if (!res.ok) throw Error("电脑服务暂时不可用");
  const obj = await res.json();
  return (
    obj.authenticated === true &&
    obj.sessionMethod === "browser-session-cookie" &&
    checkScopes(obj) &&
    Date.parse(obj.expiresAt) > Date.now()
  );
}
