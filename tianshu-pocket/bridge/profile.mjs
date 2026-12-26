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
export function prepareConnection() {
  process.umask(0o077);
  NodeFS.mkdirSync(base, { mode: 0o700, recursive: true });
  checked(base, true);
  const dest = priv.slice(0, -1);
  if (!NodeFS.existsSync(dest)) {
    const tmp = NodeFS.mkdtempSync(NodePath.join(base, "init-"));
    NodeChildProcess.execFileSync(
      "/opt/homebrew/bin/openssl",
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
