// Called only by the Mac app. Return the private local panel location over stdout, never a shell argument.
import * as NodeFS from "node:fs";
import { priv, prepareConnection } from "./profile.mjs";
import * as NodeURL from "node:url";
import * as NodeChildProcess from "node:child_process";
import * as NodeTimersPromises from "node:timers/promises";
const root = NodeURL.fileURLToPath(new URL("../", import.meta.url));
async function available() {
  try {
    const s = NodeFS.readFileSync(priv + "panel.url", "utf8").trim();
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
    if (res.ok && typeof (await res.json()).paired === "boolean") return s;
  } catch {}
  return null;
}
async function main() {
  const auto = process.argv.includes("--auto");
  if (auto) {
    try {
      if (!JSON.parse(NodeFS.readFileSync(priv + "start.json", "utf8")).enabled) return;
    } catch {
      return;
    }
  }
  if (auto) await NodeTimersPromises.setTimeout(5500);
  const initial = await available();
  if (initial) {
    if (!auto) process.stdout.write(initial);
    return;
  }
  prepareConnection();
  const child = NodeChildProcess.spawn(process.execPath, ["bridge/server.mjs"], {
    cwd: root,
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  for (let i = 0; i < (auto ? 39 : 58); i++) {
    await NodeTimersPromises.setTimeout(175);
    const current = await available();
    if (current) {
      if (!auto) process.stdout.write(current);
      return;
    }
    if (child.exitCode !== null && i > 9) break;
  }
  throw Error("连接服务未就绪，请确认电脑已联网且本机天枢已启动。");
}
main().catch(() => {
  process.exitCode = 1;
});
