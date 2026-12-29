import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

export const EXPECTED_ASSETS = [
  "fastctx-aarch64-apple-darwin.tar.gz",
  "fastctx-aarch64-unknown-linux-gnu.tar.gz",
  "fastctx-x86_64-apple-darwin.tar.gz",
  "fastctx-x86_64-pc-windows-msvc.zip",
  "fastctx-x86_64-unknown-linux-gnu.tar.gz",
];

const MANIFEST_REL = "integrations/remote-client/upstream.json";
const SHA256_RE = /^[0-9a-f]{64}$/u;
const COMMIT_RE = /^[0-9a-f]{40}$/u;

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    throw new Error("Invalid remote client manifest.");
  }
  if (typeof manifest.repository !== "string" || !/^[^/\s]+\/[^/\s]+$/u.test(manifest.repository)) {
    throw new Error("Invalid remote client repository.");
  }
  if (typeof manifest.release !== "string" || !manifest.release.trim()) {
    throw new Error("Missing remote client release tag.");
  }
  if (typeof manifest.commit !== "string" || !COMMIT_RE.test(manifest.commit)) {
    throw new Error("Remote client commit must be a 40-character lowercase SHA.");
  }
  if (!manifest.assets || typeof manifest.assets !== "object") {
    throw new Error("Missing remote client assets map.");
  }
  for (const name of EXPECTED_ASSETS) {
    const digest = manifest.assets[name];
    if (typeof digest !== "string" || !SHA256_RE.test(digest)) {
      throw new Error(`Missing or invalid SHA-256 digest for ${name}.`);
    }
  }
  return manifest;
}

async function sha256File(file) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function githubHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "tianshu-upstream-check",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub request failed (${response.status}) for ${url}`);
  }
  return response.json();
}

async function resolveTagCommit(repository, tag, fetchImpl) {
  const ref = await fetchJson(
    `https://api.github.com/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`,
    fetchImpl,
  );
  const obj = ref?.object;
  if (!obj?.sha || typeof obj.sha !== "string") {
    throw new Error(`Unable to resolve tag commit for ${tag}.`);
  }
  if (obj.type === "commit") return obj.sha;
  if (obj.type === "tag" && obj.url) {
    const annotated = await fetchJson(obj.url, fetchImpl);
    if (annotated?.object?.sha && typeof annotated.object.sha === "string") {
      return annotated.object.sha;
    }
  }
  return obj.sha;
}

function parseChecksumText(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)$/iu.exec(line.trim());
    if (match) map.set(NodePath.basename(match[2]), match[1].toLowerCase());
  }
  return map;
}

async function findPublishedChecksums(release, fetchImpl) {
  const asset = (release.assets ?? []).find((item) =>
    /^(?:sha256sums|checksums)(?:\.txt)?$/iu.test(item.name ?? ""),
  );
  if (!asset?.browser_download_url) return new Map();
  const response = await fetchImpl(asset.browser_download_url, {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return new Map();
  return parseChecksumText(await response.text());
}

async function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, content, "utf8");
  await NodeFSP.rename(tmp, file);
}

export async function syncRemoteClient(root, options = {}) {
  const {
    fetch: shouldFetch = false,
    write = false,
    release: requestedRelease,
    fetchImpl = globalThis.fetch,
    cacheDir = process.env.TIANSHU_CLIENT_CACHE,
  } = options;
  const manifestPath = NodePath.join(root, MANIFEST_REL);
  const current = validateManifest(JSON.parse(await NodeFSP.readFile(manifestPath, "utf8")));
  if (!shouldFetch && !requestedRelease && !write) {
    return `Remote client ${current.release} (${current.commit.slice(0, 10)}) manifest valid (${EXPECTED_ASSETS.length} assets).\n`;
  }
  // Upstream ships pre-releases (e.g. v1.0.1-beta.x); /releases/latest skips them.
  const releases = await fetchJson(
    `https://api.github.com/repos/${current.repository}/releases?per_page=10`,
    fetchImpl,
  );
  if (!Array.isArray(releases)) {
    throw new Error("Unexpected GitHub releases response.");
  }
  const candidate = releases.find((item) => {
    if (!item || item.draft) return false;
    if (requestedRelease && item.tag_name !== requestedRelease) return false;
    const names = new Set((item.assets ?? []).map((asset) => asset.name));
    return EXPECTED_ASSETS.every((name) => names.has(name));
  });
  if (!candidate) {
    throw new Error(
      requestedRelease
        ? `Release ${requestedRelease} with all ${EXPECTED_ASSETS.length} platform assets was not found.`
        : `No recent non-draft release contains all ${EXPECTED_ASSETS.length} platform assets.`,
    );
  }
  const commit = await resolveTagCommit(current.repository, candidate.tag_name, fetchImpl);
  if (!COMMIT_RE.test(commit)) {
    throw new Error(`Resolved invalid commit SHA for ${candidate.tag_name}.`);
  }
  if (!write) {
    if (candidate.tag_name === current.release && commit === current.commit) {
      return `Remote client is up to date at ${current.release} (${current.commit.slice(0, 10)}).\n`;
    }
    return `Remote client update available: ${current.release} (${current.commit.slice(0, 10)}) -> ${candidate.tag_name} (${commit.slice(0, 10)}).\n`;
  }
  const published = await findPublishedChecksums(candidate, fetchImpl);
  const assets = {};
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-remote-sync-"));
  try {
    for (const name of EXPECTED_ASSETS) {
      const entry = (candidate.assets ?? []).find((item) => item.name === name);
      if (!entry?.browser_download_url) {
        throw new Error(`Missing release asset URL for ${name}.`);
      }
      let file;
      if (cacheDir) {
        const cached = NodePath.join(cacheDir, name);
        if (NodeFS.existsSync(cached)) file = cached;
      }
      if (!file) {
        const response = await fetchImpl(entry.browser_download_url, {
          headers: githubHeaders(),
          signal: AbortSignal.timeout(180_000),
        });
        if (!response.ok || !response.body) {
          throw new Error(`Unable to fetch ${name} (${response.status}).`);
        }
        file = NodePath.join(temp, name);
        await NodeStreamPromises.pipeline(
          response.body,
          NodeFS.createWriteStream(file, { flags: "wx", mode: 0o600 }),
        );
      }
      const digest = await sha256File(file);
      const expected = published.get(name);
      if (expected && expected !== digest) {
        throw new Error(`Published digest mismatch for ${name}.`);
      }
      assets[name] = digest;
    }
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
  const next = validateManifest({
    repository: current.repository,
    release: candidate.tag_name,
    commit,
    assets,
  });
  await writeAtomic(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  return `Remote client manifest updated: ${current.release} -> ${next.release} (${next.commit.slice(0, 10)}).\n`;
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      fetch: { type: "boolean" },
      write: { type: "boolean" },
      release: { type: "string" },
    },
  });
  const root = NodePath.resolve(import.meta.dirname, "../..");
  process.stdout.write(await syncRemoteClient(root, values));
}
