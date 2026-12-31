import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";
const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const scopes = ["orchestration:read", "filesystem:read", "orchestration:operate"];
const permanentTtl = "36500d";
export function authHeaders(credential) {
  if (typeof credential !== "string" || !credential.trim() || /[\r\n]/.test(credential)) return {};
  return credential.startsWith("Bearer ") ? { authorization: credential } : { cookie: credential };
}
function checkScopes(obj, expected = scopes) {
  const permitted = obj.permissions ?? obj.scopes;
  return (
    Array.isArray(permitted) &&
    permitted.length === expected.length &&
    expected.every((x) => permitted.includes(x))
  );
}
async function cli(base, args) {
  const installed = NodePath.join(base, "bin", "t3");
  const compiled = NodeURL.fileURLToPath(
    new URL("../../apps/server/dist/bin.mjs", import.meta.url),
  );
  const bundled = NodeFS.existsSync(installed);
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
      ["bearer-access-token", "browser-session-cookie"].includes(row.method) &&
      Date.parse(row.expiresAt) === expires,
  );
  if (rows.length === 0) return true;
  if (rows.length !== 1 || !rows[0].sessionId) return false;
  return (await cli(base, ["session", "revoke", rows[0].sessionId])).includes("Revoked session");
}
export async function desktopEnvironment(origin) {
  const check = await fetch(origin + "/.well-known/t3/environment", {
    signal: AbortSignal.timeout(4000),
    redirect: "error",
  });
  const meta = check.ok && (await check.json());
  if (!meta.environmentId || meta.orchestrationProtocolVersion !== 2)
    throw Error("无法连接到天枢桌面服务");
  return meta.environmentId;
}

export async function connectDesktop(origin, base) {
  const environmentId = await desktopEnvironment(origin);
  const label = "天枢随行 · Android " + NodeCrypto.randomBytes(6).toString("hex");
  const issued = JSON.parse(
    await cli(base, [
      "session",
      "issue",
      "--ttl",
      permanentTtl,
      "--label",
      label,
      "--subject",
      "tianshu-pocket",
      "--json",
      ...scopes.flatMap((s) => ["--scope", s]),
    ]),
  );
  const expires = Date.parse(issued.expiresAt);
  const cookie =
    typeof issued.token === "string" && issued.token.trim() && !/[\r\n]/.test(issued.token)
      ? "Bearer " + issued.token
      : "";
  if (
    !cookie ||
    issued.method !== "bearer-access-token" ||
    !checkScopes(issued) ||
    !(expires > Date.now()) ||
    !(await validSession(origin, cookie))
  ) {
    if (Number.isFinite(expires)) await revokeDesktop(base, { label, expires }).catch(() => false);
    throw Error("未取得预期的会话");
  }
  return { cookie, expires, label, environmentId };
}

// Revalidate an existing grant on its original environment without issuing a new one.
export async function resumeDesktop(origin, desktop) {
  if ((await desktopEnvironment(origin)) !== desktop.environmentId) throw Error("天枢环境已改变");
  if (desktop.cookie.startsWith("Bearer ")) {
    if (!(await validSession(origin, desktop.cookie)))
      throw Object.assign(Error("手机授权已失效"), { statusCode: 401 });
    return desktop.cookie;
  }
  const response = await fetch(origin + "/api/auth/session", {
    signal: AbortSignal.timeout(4000),
    redirect: "error",
  });
  const name = response.ok && (await response.json()).auth?.sessionCookieName;
  if (!/^t3_session_[a-zA-Z0-9_]+$/.test(name)) throw Error("天枢会话信息无效");
  const cookie = name + desktop.cookie.slice(desktop.cookie.indexOf("="));
  if (!(await validSession(origin, cookie)))
    throw Object.assign(Error("手机授权已失效"), { statusCode: 401 });
  return cookie;
}

export async function validSession(origin, cookie) {
  const headers = authHeaders(cookie);
  if (!Object.keys(headers).length) return false;
  const res = await fetch(origin + "/api/auth/session", {
    headers,
    signal: AbortSignal.timeout(5000),
    redirect: "manual",
  });
  if ([401, 403].includes(res.status)) return false;
  if (!res.ok) throw Error("电脑服务暂时不可用");
  const obj = await res.json();
  const expectedMethod = cookie.startsWith("Bearer ")
    ? "bearer-access-token"
    : "browser-session-cookie";
  return (
    obj.authenticated === true &&
    obj.sessionMethod === expectedMethod &&
    checkScopes(obj) &&
    Date.parse(obj.expiresAt) > Date.now()
  );
}
