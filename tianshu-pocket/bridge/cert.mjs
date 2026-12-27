import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeCrypto from "node:crypto";
import { priv } from "./profile.mjs";
export { priv };
export function makeTLS(hosts) {
  const names = [...new Set(hosts)].map((x) => {
    if (NodeNet.isIP(x)) return "IP:" + x;
    if (!/^[a-z0-9][a-z0-9.-]{0,220}$/i.test(x)) throw Error("主机名无效");
    return "DNS:" + x;
  });
  const run = (args) =>
    NodeChildProcess.execFileSync("/opt/homebrew/bin/openssl", args, { cwd: priv, stdio: "pipe" });
  const id = NodeCrypto.randomBytes(12).toString("hex");
  const out = "tls-" + id + "/";
  NodeFS.mkdirSync(priv + out, { mode: 0o700 });
  NodeFS.writeFileSync(
    priv + out + "profile",
    "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=" +
      names.join(",") +
      "\n",
    { mode: 0o600 },
  );
  run([
    "req",
    "-new",
    "-nodes",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-keyout",
    out + "server.key",
    "-subj",
    "/CN=Tianshu Pocket",
    "-out",
    out + "req",
  ]);
  run([
    "x509",
    "-req",
    "-in",
    out + "req",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-set_serial",
    "0x" + id,
    "-days",
    "90",
    "-sha256",
    "-extfile",
    out + "profile",
    "-out",
    out + "server.pem",
  ]);
  return {
    cert: NodeFS.readFileSync(priv + out + "server.pem"),
    key: NodeFS.readFileSync(priv + out + "server.key"),
    minVersion: "TLSv1.2",
  };
}
