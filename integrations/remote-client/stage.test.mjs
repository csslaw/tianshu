import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { assetFor, publicAddress, verifyArchive } from "./stage.mjs";
import { EXPECTED_ASSETS, syncRemoteClient } from "./sync.mjs";

it("pairs a desktop build with an upstream archive and rejects an unverified payload", async () => {
  expect(assetFor("mac", "arm64")).toBe("fastctx-aarch64-apple-darwin.tar.gz");
  expect(assetFor("win", "x64")).toBe("fastctx-x86_64-pc-windows-msvc.zip");
  expect(assetFor("linux", "arm64")).toBe("fastctx-aarch64-unknown-linux-gnu.tar.gz");
  expect(() => assetFor("linux", "armv7l")).toThrow("Unsupported");
  await expect(
    verifyArchive(assetFor("mac", "arm64"), new URL("./upstream.json", import.meta.url)),
  ).rejects.toThrow("Unexpected digest");
});

it("only embeds valid hub endpoints without accounts, secrets, paths or invalid ports", () => {
  expect(publicAddress()).toBe("");
  expect(publicAddress("  [::1]:7443 ")).toBe("[::1]:7443");
  expect(publicAddress("hub.example.test")).toBe("hub.example.test");
  for (const unsafe of [
    "name:p@ss@hub",
    "hub/?token=dummy",
    "example.test:0",
    "127.0.0.1:70000",
    "[abc]",
    "..",
    "not a host",
  ]) {
    expect(() => publicAddress(unsafe)).toThrow("Expected a public host");
  }
});

it("validates, previews, and updates the remote client manifest including pre-releases", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "remote-client-sync-"));
  const cacheDir = NodePath.join(root, "cache");
  try {
    const manifestDir = NodePath.join(root, "integrations/remote-client");
    NodeFS.mkdirSync(manifestDir, { recursive: true });
    NodeFS.mkdirSync(cacheDir, { recursive: true });
    const oldAssets = Object.fromEntries(EXPECTED_ASSETS.map((name) => [name, "0".repeat(64)]));
    NodeFS.writeFileSync(
      NodePath.join(manifestDir, "upstream.json"),
      JSON.stringify({
        repository: "example/remote-client",
        release: "v1.0.1-beta.1",
        commit: "a".repeat(40),
        assets: oldAssets,
      }),
    );
    const newDigests = {};
    for (const name of EXPECTED_ASSETS) {
      const payload = Buffer.from(`archive:${name}`);
      NodeFS.writeFileSync(NodePath.join(cacheDir, name), payload);
      newDigests[name] = NodeCrypto.createHash("sha256").update(payload).digest("hex");
    }
    const fetchImpl = async (url) => {
      if (url.endsWith("/releases?per_page=10")) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v1.0.1-beta.2",
              draft: false,
              prerelease: true,
              assets: [
                ...EXPECTED_ASSETS.map((name) => ({
                  name,
                  browser_download_url: `https://example.invalid/${name}`,
                })),
                { name: "SHA256SUMS", browser_download_url: "https://example.invalid/SHA256SUMS" },
              ],
            },
          ]),
        );
      }
      if (url.endsWith("/git/ref/tags/v1.0.1-beta.2")) {
        return new Response(
          JSON.stringify({
            object: { type: "tag", sha: "b".repeat(40), url: "https://example.invalid/tag" },
          }),
        );
      }
      if (url === "https://example.invalid/tag") {
        return new Response(JSON.stringify({ object: { type: "commit", sha: "c".repeat(40) } }));
      }
      if (url.endsWith("/SHA256SUMS")) {
        return new Response(
          EXPECTED_ASSETS.map((name) => `${newDigests[name]}  ${name}`).join("\n"),
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    };
    await expect(syncRemoteClient(root)).resolves.toContain("manifest valid");
    await expect(syncRemoteClient(root, { fetch: true, fetchImpl })).resolves.toContain(
      "v1.0.1-beta.1 (aaaaaaaaaa) -> v1.0.1-beta.2 (cccccccccc)",
    );
    await expect(
      syncRemoteClient(root, { fetch: true, write: true, fetchImpl, cacheDir }),
    ).resolves.toContain("manifest updated: v1.0.1-beta.1 -> v1.0.1-beta.2");
    const updated = JSON.parse(
      NodeFS.readFileSync(NodePath.join(manifestDir, "upstream.json"), "utf8"),
    );
    expect(updated.commit).toBe("c".repeat(40));
    expect(updated.assets).toEqual(newDigests);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
