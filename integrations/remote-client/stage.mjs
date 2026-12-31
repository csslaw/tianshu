import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";
import * as NodeURL from "node:url";
import * as NodeStreamPromises from "node:stream/promises";

const manifest = JSON.parse(
  await NodeFSP.readFile(new URL("./upstream.json", import.meta.url), "utf8"),
);
const execute = NodeUtil.promisify(NodeChildProcess.execFile);
const notices = ["LICENSE-APACHE", "NOTICE", "THIRD_PARTY_LICENSES.md"];

export function assetFor(platform, arch) {
  const system = { mac: "apple-darwin", win: "pc-windows-msvc", linux: "unknown-linux-gnu" }[
    platform
  ];
  if (!system || !["arm64", "x64"].includes(arch)) throw new Error("Unsupported desktop target");
  const cpu = arch === "x64" || platform === "win" ? "x86_64" : "aarch64";
  const name = "fastctx-" + cpu + "-" + system + (platform === "win" ? ".zip" : ".tar.gz");
  if (!/^[0-9a-f]{64}$/u.test(manifest.assets[name])) throw new Error("Missing upstream digest");
  return name;
}
export function publicAddress(value) {
  if (!value) return "";
  const text = value.trim();
  const match = /^(?:([a-z0-9.-]+)|\[([a-f0-9:]+)\])(?::([0-9]{1,5}))?$/iu.exec(text);
  const port = Number(match?.[3] ?? 7443);
  const validHost = match?.[1]
    ? match[1].length <= 253 &&
      match[1].split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(label))
    : !!match?.[2] && NodeNet.isIPv6(match[2]);
  if (!validHost || !port || port > 65535)
    throw new Error("Expected a public host or host:port with no credentials");
  return text;
}
async function fetchArchive(name, temp) {
  if (process.env.TIANSHU_CLIENT_CACHE)
    return NodePath.join(process.env.TIANSHU_CLIENT_CACHE, name);
  const response = await fetch(
    "https://github.com/" +
      manifest.repository +
      "/releases/download/" +
      manifest.release +
      "/" +
      name,
    { signal: AbortSignal.timeout(180000) },
  );
  if (!response.ok || !response.body)
    throw new Error("Unable to fetch " + name + " (" + response.status + ")");
  const file = NodePath.join(temp, name);
  await NodeStreamPromises.pipeline(
    response.body,
    NodeFS.createWriteStream(file, { flags: "wx", mode: 0o600 }),
  );
  return file;
}
export async function verifyArchive(name, file) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const bytes of NodeFS.createReadStream(file)) hash.update(bytes);
  if (hash.digest("hex") !== manifest.assets[name])
    throw new Error("Unexpected digest for " + name);
}
export async function stage(target, platform, arch, hostPlatform) {
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-workbench-"));
  try {
    const binary = platform === "win" ? "fastctx.exe" : "fastctx";
    const cpus = platform === "mac" && arch === "universal" ? ["arm64", "x64"] : [arch];
    const bins = [];
    for (const cpu of cpus) {
      const name = assetFor(platform, cpu);
      const file = await fetchArchive(name, temp);
      await verifyArchive(name, file);
      const out = NodePath.join(temp, cpu);
      await NodeFSP.mkdir(out);
      if (platform === "win" && hostPlatform === "linux")
        await execute("unzip", ["-q", NodePath.resolve(file), binary, ...notices, "-d", out]);
      else {
        const tarBin =
          hostPlatform === "win32"
            ? `${process.env.SystemRoot || "C:\\Windows"}\\System32\\tar.exe`
            : "tar";
        await execute(tarBin, ["-xf", NodePath.resolve(file), "-C", out, binary, ...notices], {
          windowsHide: true,
        });
      }
      bins.push(NodePath.join(out, binary));
    }
    await NodeFSP.mkdir(target, { recursive: true });
    const dest = NodePath.join(target, binary);
    if (bins.length > 1) await execute("lipo", ["-create", ...bins, "-output", dest]);
    else await NodeFSP.copyFile(bins[0], dest);
    if (platform !== "win") await NodeFSP.chmod(dest, 0o755);
    for (const name of notices) {
      await NodeFSP.copyFile(NodePath.join(temp, cpus[0], name), NodePath.join(target, name));
      await NodeFSP.chmod(NodePath.join(target, name), 0o644);
    }
    const address = publicAddress(process.env.TIANSHU_WORKBENCH_HUB);
    await NodeFSP.writeFile(
      NodePath.join(target, "client.json"),
      JSON.stringify({ release: manifest.release, address }) + "\n",
    );
    await NodeFSP.chmod(NodePath.join(target, "client.json"), 0o644);
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const [target, platform, arch, hostPlatform] = process.argv.slice(2);
  await stage(target, platform, arch, hostPlatform);
}
