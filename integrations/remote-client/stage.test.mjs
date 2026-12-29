import { expect, it } from "vite-plus/test";
import { assetFor, publicAddress, verifyArchive } from "./stage.mjs";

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
