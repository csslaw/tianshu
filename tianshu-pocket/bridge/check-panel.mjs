import { availablePanel } from "./profile.mjs";
import * as NodeChildProcess from "node:child_process";

try {
  const url = await availablePanel();
  if (!url) process.exitCode = 1;
  else NodeChildProcess.execFileSync("/usr/bin/open", [url], { stdio: "ignore" });
} catch (error) {
  console.error(error.code === "OTHER_HOME" ? error.message : "无法打开已运行的随行服务。");
  process.exitCode = 2;
}
