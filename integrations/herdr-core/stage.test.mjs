import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { archiveNameFor, targetKeyFor, verifyArchive } from "./stage.mjs";
import { EXPECTED_TARGETS, syncHerdrCore } from "./sync.mjs";

it("maps desktop builds to upstream Herdr Core targets and rejects bad digests", async () => {
  expect(targetKeyFor("mac", "arm64")).toBe("macos-aarch64");
  expect(targetKeyFor("mac", "x64")).toBe("macos-x86_64");
  expect(targetKeyFor("linux", "x64")).toBe("linux-x86_64");
  expect(targetKeyFor("win", "x64")).toBe("windows-x86_64");
  expect(archiveNameFor("mac", "arm64")).toBe("herdr-core-macos-aarch64.tar.gz");
  expect(() => targetKeyFor("linux", "armv7l")).toThrow("Unsupported");
  await expect(
    verifyArchive(targetKeyFor("mac", "arm64"), new URL("./upstream.json", import.meta.url)),
  ).rejects.toThrow("Unexpected digest");
});

it("validates, previews, and updates the Herdr Core manifest while guarding generation bumps", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "herdr-sync-"));
  try {
    const dir = NodePath.join(root, "integrations/herdr-core");
    NodeFS.mkdirSync(dir, { recursive: true });
    const targets = (version, fill) =>
      Object.fromEntries(
        EXPECTED_TARGETS.map((key) => [
          key,
          { url: `https://example.invalid/${version}/${key}.tar.gz`, sha256: fill.repeat(64) },
        ]),
      );
    NodeFS.writeFileSync(
      NodePath.join(dir, "upstream.json"),
      JSON.stringify({
        repository: "herdrdev/herdr-core",
        manifestUrl: "https://example.invalid/latest.json",
        version: "0.1.23",
        generation: 1,
        license: "Apache-2.0",
        targets: targets("0.1.23", "a"),
      }),
    );
    await expect(syncHerdrCore(root)).resolves.toContain("manifest valid");
    const fetchNext = async () =>
      new Response(
        JSON.stringify({ version: "0.1.24", generation: 1, targets: targets("0.1.24", "b") }),
      );
    await expect(syncHerdrCore(root, { fetch: true, fetchImpl: fetchNext })).resolves.toContain(
      "0.1.23 (gen 1) -> 0.1.24 (gen 1)",
    );
    await expect(
      syncHerdrCore(root, { fetch: true, write: true, fetchImpl: fetchNext }),
    ).resolves.toContain("updated: 0.1.23 -> 0.1.24");
    const fetchGen2 = async () =>
      new Response(
        JSON.stringify({ version: "0.2.0", generation: 2, targets: targets("0.2.0", "c") }),
      );
    await expect(
      syncHerdrCore(root, { fetch: true, write: true, fetchImpl: fetchGen2 }),
    ).rejects.toThrow("generation changed");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
