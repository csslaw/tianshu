import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

const manifest = JSON.parse(
  await NodeFSP.readFile(new URL("./upstream.json", import.meta.url), "utf8"),
);
const execute = NodeUtil.promisify(NodeChildProcess.execFile);

export function targetKeyFor(platform, arch) {
  const os = { mac: "macos", win: "windows", linux: "linux" }[platform];
  if (!os || !["arm64", "x64"].includes(arch)) throw new Error("Unsupported desktop target");
  const cpu = arch === "x64" || platform === "win" ? "x86_64" : "aarch64";
  const key = `${os}-${cpu}`;
  const entry = manifest.targets?.[key];
  if (!entry || !/^[0-9a-f]{64}$/u.test(entry.sha256)) {
    throw new Error(`Missing upstream digest for ${key}`);
  }
  return key;
}

export function archiveNameFor(platform, arch) {
  const key = targetKeyFor(platform, arch);
  const url = manifest.targets[key].url;
  return NodePath.posix.basename(new URL(url).pathname);
}

async function fetchArchive(key, temp) {
  const entry = manifest.targets[key];
  const name = NodePath.posix.basename(new URL(entry.url).pathname);
  if (process.env.TIANSHU_HERDR_CACHE) {
    return { name, file: NodePath.join(process.env.TIANSHU_HERDR_CACHE, name) };
  }
  const response = await fetch(entry.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) {
    throw new Error(`Unable to fetch ${name} (${response.status})`);
  }
  const file = NodePath.join(temp, name);
  await NodeStreamPromises.pipeline(
    response.body,
    NodeFS.createWriteStream(file, { flags: "wx", mode: 0o600 }),
  );
  return { name, file };
}

export async function verifyArchive(key, file) {
  const expected = manifest.targets?.[key]?.sha256;
  if (!/^[0-9a-f]{64}$/u.test(expected)) throw new Error(`Missing upstream digest for ${key}`);
  const hash = NodeCrypto.createHash("sha256");
  for await (const bytes of NodeFS.createReadStream(file)) hash.update(bytes);
  if (hash.digest("hex") !== expected) throw new Error(`Unexpected digest for ${key}`);
}

export async function stage(target, platform, arch, hostPlatform) {
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "herdr-core-stage-"));
  try {
    const binary = platform === "win" ? "herdr-core.exe" : "herdr-core";
    const cpus = platform === "mac" && arch === "universal" ? ["arm64", "x64"] : [arch];
    const bins = [];
    let firstOut;
    for (const cpu of cpus) {
      const key = targetKeyFor(platform, cpu);
      const { file } = await fetchArchive(key, temp);
      await verifyArchive(key, file);
      const out = NodePath.join(temp, cpu);
      await NodeFSP.mkdir(out, { recursive: true });
      if (platform === "win" && hostPlatform === "linux") {
        await execute("unzip", ["-q", NodePath.resolve(file), "-d", out]);
      } else {
        const tarBin =
          hostPlatform === "win32"
            ? `${process.env.SystemRoot || "C:\\Windows"}\\System32\\tar.exe`
            : "tar";
        await execute(tarBin, ["-xf", NodePath.resolve(file), "-C", out], { windowsHide: true });
      }
      if (!firstOut) firstOut = out;
      bins.push(NodePath.join(out, binary));
    }
    await NodeFSP.mkdir(target, { recursive: true });
    const dest = NodePath.join(target, binary);
    if (bins.length > 1) {
      await execute("lipo", ["-create", ...bins, "-output", dest]);
    } else {
      await NodeFSP.copyFile(bins[0], dest);
    }
    if (platform !== "win") await NodeFSP.chmod(dest, 0o755);
    if (platform === "win") {
      const conpty = NodePath.join(firstOut, "conpty");
      if (NodeFS.existsSync(conpty)) {
        await NodeFSP.cp(conpty, NodePath.join(target, "conpty"), { recursive: true });
      }
    }
    const licenseSrc = NodePath.join(firstOut, "LICENSE");
    await NodeFSP.copyFile(
      NodeFS.existsSync(licenseSrc) ? licenseSrc : new URL("./LICENSE", import.meta.url),
      NodePath.join(target, "LICENSE"),
    );
    const noticesSrc = NodePath.join(firstOut, "THIRD-PARTY-NOTICES");
    if (NodeFS.existsSync(noticesSrc)) {
      await NodeFSP.cp(noticesSrc, NodePath.join(target, "THIRD-PARTY-NOTICES"), {
        recursive: true,
      });
    }
    await NodeFSP.writeFile(
      NodePath.join(target, "manifest.json"),
      JSON.stringify({ version: manifest.version, generation: manifest.generation }, null, 2) +
        "\n",
      "utf8",
    );
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [target, platform, arch, hostPlatform = ""] = process.argv.slice(2);
  if (!target || !platform || !arch) {
    throw new Error("Usage: stage.mjs <target-dir> <mac|win|linux> <arm64|x64|universal>");
  }
  await stage(target, platform, arch, hostPlatform);
}
