import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

export const desktopHome = NodePath.resolve(
  process.env.T3CODE_HOME?.trim() || NodePath.join(NodeOS.homedir(), ".tianshu"),
);
export const homeId = (base) =>
  NodeCrypto.createHash("sha256").update(NodePath.resolve(base)).digest("hex");

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// A detached bridge can outlive the desktop process and its chosen port.
export function liveBackend(base, expectedPort) {
  const file = NodePath.join(base, "userdata", "server-runtime.json");
  let current;
  return () => {
    if (current && alive(current.pid)) return current;
    const { version, pid, port } = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    if (
      version !== 1 ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      (!current && expectedPort !== undefined && port !== expectedPort) ||
      !alive(pid)
    )
      throw Error("未找到当前天枢的本机服务。");
    current = { pid, port, origin: "http://127.0.0.1:" + port };
    return current;
  };
}
