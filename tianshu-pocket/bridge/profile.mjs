import { desktopHome, homeId } from "./backend.mjs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";

// Per macOS account. Never inspect a configuration shipped beside the program.
const base = NodePath.join(NodeOS.homedir(), "Library", "Application Support", "Tianshu Pocket");
export const priv =
  NodePath.join(base, process.argv.includes("--test") ? "testing" : "connection") + NodePath.sep;
function checked(path, folder) {
  const stat = NodeFS.lstatSync(path);
  if (
    !(folder ? stat.isDirectory() : stat.isFile()) ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o077) !== 0
  )
    throw Error("请检查本机天枢随行数据目录的所有者和访问权限。");
}
export function opensslPath() {
  for (const candidate of [
    "/opt/homebrew/bin/openssl",
    "/usr/local/bin/openssl",
    "/usr/bin/openssl",
  ]) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return "openssl";
}
export function prepareConnection() {
  process.umask(0o077);
  NodeFS.mkdirSync(base, { mode: 0o700, recursive: true });
  checked(base, true);
  const dest = priv.slice(0, -1);
  if (!NodeFS.existsSync(dest)) {
    const tmp = NodeFS.mkdtempSync(NodePath.join(base, "init-"));
    NodeChildProcess.execFileSync(
      opensslPath(),
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-sha256",
        "-days",
        "3650",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
        "-subj",
        "/CN=Tianshu Pocket Local Certificate",
        "-addext",
        "basicConstraints=critical,CA:TRUE,pathlen:0",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
      ],
      { cwd: tmp, stdio: "pipe" },
    );
    NodeFS.renameSync(tmp, dest);
  }
  checked(dest, true);
  checked(priv + "ca.key", false);
  checked(priv + "ca.pem", false);
}

export async function inspectPanel(file = priv + "panel.url") {
  let state, s;
  try {
    s = NodeFS.readFileSync(file, "utf8").trim();
    if (!/^http:\/\/127\.0\.0\.1:43775\/#[-_a-zA-Z0-9]{43}$/.test(s)) return null;
    const u = new URL(s);
    const res = await fetch(u.origin + "/control", {
      method: "POST",
      headers: {
        origin: u.origin,
        authorization: "Bearer " + u.hash.slice(1),
        "content-type": "application/json",
      },
      body: '{"action":"state"}',
      signal: AbortSignal.timeout(900),
      redirect: "error",
    });
    if (!res.ok) return null;
    state = await res.json();
  } catch {
    return null;
  }
  if (typeof state?.paired !== "boolean") return null;
  if (state.homeId !== homeId(desktopHome))
    throw Object.assign(Error("请先在原连接页停止其他实例的随行服务。"), { code: "OTHER_HOME" });
  return { url: s, state };
}

export async function availablePanel(file = priv + "panel.url") {
  const result = await inspectPanel(file);
  return result?.url ?? null;
}

export async function stopPanel(url) {
  if (!/^http:\/\/127\.0\.0\.1:43775\/#[-_a-zA-Z0-9]{43}$/.test(url)) return false;
  try {
    const u = new URL(url);
    const res = await fetch(u.origin + "/control", {
      method: "POST",
      headers: {
        origin: u.origin,
        authorization: "Bearer " + u.hash.slice(1),
        "content-type": "application/json",
      },
      body: '{"action":"stop","confirm":true}',
      signal: AbortSignal.timeout(1500),
      redirect: "error",
    });
    return res.ok;
  } catch {
    return false;
  }
}
