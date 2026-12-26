import { priv } from "./profile.mjs";
import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";
try {
  const url = new URL(NodeFS.readFileSync(priv + "panel.url", "utf8"));
  if (!/^http:\/\/127\.0\.0\.1:43775\/#[-_a-zA-Z0-9]{43}$/.test(url.href)) process.exit(1);
  const res = await fetch(url.origin + "/", {
    signal: AbortSignal.timeout(800),
    redirect: "error",
  });
  if (res.ok && (await res.text()).includes("连接手机 · 天枢随行")) {
    NodeChildProcess.execFileSync("/usr/bin/open", [url.href], { stdio: "ignore" });
    process.exit(0);
  }
} catch {}
process.exit(1);
