import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

export const EXPECTED_TARGETS = [
  "macos-aarch64",
  "macos-x86_64",
  "linux-aarch64",
  "linux-x86_64",
  "windows-x86_64",
];

const MANIFEST_REL = "integrations/herdr-core/upstream.json";
const SHA256_RE = /^[0-9a-f]{64}$/u;

export function validateHerdrManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error("Invalid Herdr Core manifest.");
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new Error("Missing Herdr Core version.");
  }
  if (!Number.isInteger(manifest.generation) || manifest.generation < 1) {
    throw new Error("Invalid Herdr Core protocol generation.");
  }
  if (!manifest.targets || typeof manifest.targets !== "object") {
    throw new Error("Missing Herdr Core targets map.");
  }
  for (const key of EXPECTED_TARGETS) {
    const entry = manifest.targets[key];
    if (!entry || typeof entry.url !== "string" || !entry.url.startsWith("https://")) {
      throw new Error(`Missing or invalid URL for ${key}.`);
    }
    if (typeof entry.sha256 !== "string" || !SHA256_RE.test(entry.sha256)) {
      throw new Error(`Missing or invalid SHA-256 digest for ${key}.`);
    }
  }
  return manifest;
}

async function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, content, "utf8");
  await NodeFSP.rename(tmp, file);
}

export async function syncHerdrCore(root, options = {}) {
  const { fetch: shouldFetch = false, write = false, fetchImpl = globalThis.fetch } = options;
  const manifestPath = NodePath.join(root, MANIFEST_REL);
  const current = validateHerdrManifest(JSON.parse(await NodeFSP.readFile(manifestPath, "utf8")));
  if (!shouldFetch && !write) {
    return `Herdr Core ${current.version} (gen ${current.generation}) manifest valid (${EXPECTED_TARGETS.length} targets).\n`;
  }
  const response = await fetchImpl(current.manifestUrl, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Unable to fetch Herdr Core manifest (${response.status}).`);
  }
  const latest = validateHerdrManifest(await response.json());
  if (!write) {
    if (
      latest.version === current.version &&
      latest.generation === current.generation &&
      EXPECTED_TARGETS.every((key) => latest.targets[key].sha256 === current.targets[key].sha256)
    ) {
      return `Herdr Core is up to date at ${current.version} (gen ${current.generation}).\n`;
    }
    return `Herdr Core update available: ${current.version} (gen ${current.generation}) -> ${latest.version} (gen ${latest.generation}).\n`;
  }
  if (latest.generation !== current.generation) {
    throw new Error(
      `Herdr Core generation changed (${current.generation} -> ${latest.generation}). Review protocol compatibility before updating.`,
    );
  }
  const next = validateHerdrManifest({
    repository: current.repository,
    manifestUrl: current.manifestUrl,
    version: latest.version,
    generation: latest.generation,
    license: current.license,
    targets: Object.fromEntries(EXPECTED_TARGETS.map((key) => [key, latest.targets[key]])),
  });
  await writeAtomic(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  return `Herdr Core manifest updated: ${current.version} -> ${next.version}.\n`;
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      fetch: { type: "boolean" },
      write: { type: "boolean" },
    },
  });
  const root = NodePath.resolve(import.meta.dirname, "../..");
  process.stdout.write(await syncHerdrCore(root, values));
}
