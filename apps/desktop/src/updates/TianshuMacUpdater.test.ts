// @effect-diagnostics nodeBuiltinImport:off -- Live updater tests exercise real local HTTP, ditto zip, plutil, and /bin/sh swap scripts against temp directories.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as TianshuMacUpdater from "./TianshuMacUpdater.ts";

const COMMIT_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const VALID_SHA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeManifest(
  overrides: Partial<TianshuMacUpdater.TianshuReleaseManifest> = {},
): TianshuMacUpdater.TianshuReleaseManifest {
  return {
    schemaVersion: 1,
    app: "tianshu",
    platform: "darwin",
    arch: "arm64",
    version: "0.1.12",
    commit: COMMIT_B,
    buildSeq: 43,
    publishedAt: "2026-12-30T10:00:00.000Z",
    zipFileName: "Tianshu-0.1.12-arm64.zip",
    zipUrl:
      "https://github.com/doctorllll/tianshu/releases/download/build-43/Tianshu-0.1.12-arm64.zip",
    sha256: VALID_SHA,
    size: 1024,
    bundleId: TianshuMacUpdater.TIANSHU_BUNDLE_ID,
    releaseNotes: ["feat(desktop): direct updater"],
    releaseUrl: "https://github.com/doctorllll/tianshu/releases/tag/build-43",
    ...overrides,
  };
}

function sha256Hex(buffer: Buffer): string {
  return NodeCrypto.createHash("sha256").update(buffer).digest("hex");
}

function execFilePromise(file: string, args: ReadonlyArray<string>): Promise<void> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(file, [...args], (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function runShellScript(scriptPath: string, args: ReadonlyArray<string>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn("/bin/sh", [scriptPath, ...args], {
      stdio: "ignore",
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code));
  });
}

function waitForFile(filePath: string): {
  readonly promise: Promise<void>;
  readonly cancel: () => void;
} {
  const dir = NodePath.dirname(filePath);
  const name = NodePath.basename(filePath);
  let watcher: NodeFS.FSWatcher | undefined;
  let settled = false;
  const promise = new Promise<void>((resolve, reject) => {
    if (NodeFS.existsSync(filePath)) {
      settled = true;
      resolve();
      return;
    }
    try {
      watcher = NodeFS.watch(dir, (_event, filename) => {
        if (settled) return;
        if ((filename === null || filename === name) && NodeFS.existsSync(filePath)) {
          settled = true;
          watcher?.close();
          resolve();
        }
      });
      watcher.on("error", (error) => {
        if (settled) return;
        settled = true;
        watcher?.close();
        reject(error);
      });
      if (NodeFS.existsSync(filePath)) {
        settled = true;
        watcher.close();
        resolve();
      }
    } catch (error) {
      settled = true;
      reject(error);
    }
  });
  return {
    promise,
    cancel: () => {
      if (!settled) {
        settled = true;
        watcher?.close();
      }
    },
  };
}

async function createFakeAppBundle(
  bundlePath: string,
  options: { readonly bundleId: string; readonly executableBody: string },
): Promise<void> {
  const macOsDir = NodePath.join(bundlePath, "Contents", "MacOS");
  await NodeFSP.mkdir(macOsDir, { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${options.bundleId}</string>
  <key>CFBundleExecutable</key>
  <string>Tianshu</string>
</dict>
</plist>
`;
  await NodeFSP.writeFile(NodePath.join(bundlePath, "Contents", "Info.plist"), plist, "utf8");
  const binaryPath = NodePath.join(macOsDir, "Tianshu");
  await NodeFSP.writeFile(binaryPath, options.executableBody, { encoding: "utf8", mode: 0o755 });
  await NodeFSP.chmod(binaryPath, 0o755);
}

async function startLocalServer(
  handler: NodeHttp.RequestListener,
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> {
  const server = NodeHttp.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

describe("TianshuMacUpdater pure helpers", () => {
  it("formats build versions with buildSeq only when positive", () => {
    assert.equal(
      TianshuMacUpdater.formatTianshuBuildVersion({ version: "0.1.11", buildSeq: 42 }),
      "0.1.11+42",
    );
    assert.equal(
      TianshuMacUpdater.formatTianshuBuildVersion({ version: "0.1.11", buildSeq: 0 }),
      "0.1.11",
    );
    assert.equal(TianshuMacUpdater.formatTianshuBuildVersion({ version: "0.1.11" }), "0.1.11");
  });

  it("compares releases by commit equality, semver, and then buildSeq", () => {
    assert.isFalse(
      TianshuMacUpdater.isNewerTianshuRelease(
        { version: "0.1.11", commit: COMMIT_A, buildSeq: 1 },
        makeManifest({ version: "0.2.0", commit: COMMIT_A.toUpperCase(), buildSeq: 99 }),
      ),
    );
    assert.isTrue(
      TianshuMacUpdater.isNewerTianshuRelease(
        { version: "0.1.11", commit: COMMIT_A, buildSeq: 42 },
        makeManifest({ version: "0.1.12", commit: COMMIT_B, buildSeq: 1 }),
      ),
    );
    assert.isFalse(
      TianshuMacUpdater.isNewerTianshuRelease(
        { version: "0.1.12", commit: COMMIT_A, buildSeq: 42 },
        makeManifest({ version: "0.1.11", commit: COMMIT_B, buildSeq: 99 }),
      ),
    );
    assert.isTrue(
      TianshuMacUpdater.isNewerTianshuRelease(
        { version: "0.1.11", commit: COMMIT_A, buildSeq: 41 },
        makeManifest({ version: "0.1.11", commit: COMMIT_B, buildSeq: 42 }),
      ),
    );
    assert.isFalse(
      TianshuMacUpdater.isNewerTianshuRelease(
        { version: "0.1.11", commit: COMMIT_A, buildSeq: 42 },
        makeManifest({ version: "0.1.11", commit: COMMIT_B, buildSeq: 42 }),
      ),
    );
    assert.isTrue(
      TianshuMacUpdater.isNewerTianshuRelease(
        { version: "0.1.11" },
        makeManifest({ version: "0.1.11", buildSeq: 1 }),
      ),
    );
  });

  it("enforces feed and zip URL allowlists strictly", () => {
    const validFeed =
      "https://github.com/doctorllll/tianshu/releases/latest/download/latest-mac-arm64.json";
    assert.isTrue(TianshuMacUpdater.validateTianshuFeedUrl(validFeed, false));
    assert.isTrue(TianshuMacUpdater.validateTianshuZipUrl(validFeed, false));

    assert.isFalse(
      TianshuMacUpdater.validateTianshuFeedUrl(
        "https://github.com/pingdotgg/t3code/releases/latest/download/latest-mac-arm64.json",
        true,
      ),
    );
    assert.isFalse(
      TianshuMacUpdater.validateTianshuFeedUrl("file:///tmp/latest-mac-arm64.json", true),
    );
    assert.isFalse(
      TianshuMacUpdater.validateTianshuFeedUrl("http://example.com/latest-mac-arm64.json", true),
    );
    assert.isFalse(
      TianshuMacUpdater.validateTianshuFeedUrl(
        "http://127.0.0.1:4141/latest-mac-arm64.json",
        false,
      ),
    );
    assert.isTrue(
      TianshuMacUpdater.validateTianshuFeedUrl("http://127.0.0.1:4141/latest-mac-arm64.json", true),
    );
    assert.isTrue(
      TianshuMacUpdater.validateTianshuFeedUrl("http://localhost:4141/latest-mac-arm64.json", true),
    );
    assert.isFalse(
      TianshuMacUpdater.validateTianshuFeedUrl("http://localhost/latest-mac-arm64.json", true),
    );

    assert.isTrue(
      TianshuMacUpdater.validateTianshuZipUrl(
        "https://objects.githubusercontent.com/github-production-release-asset/abc",
        false,
      ),
    );
    assert.isTrue(
      TianshuMacUpdater.validateTianshuZipUrl(
        "https://release-assets.githubusercontent.com/github-production-release-asset/abc",
        false,
      ),
    );
    assert.isTrue(
      TianshuMacUpdater.validateTianshuZipUrl(
        "https://github-releases.githubusercontent.com/abc",
        false,
      ),
    );
    assert.isFalse(
      TianshuMacUpdater.validateTianshuZipUrl("https://evil.example.com/Tianshu.zip", true),
    );
    assert.isFalse(
      TianshuMacUpdater.validateTianshuZipUrl(
        "https://github.com/pingdotgg/t3code/releases/download/v1/app.zip",
        true,
      ),
    );
  });

  it("decodes legacy build markers and validates release manifest constraints", () => {
    const decodeMarker = Schema.decodeUnknownSync(TianshuMacUpdater.TianshuBuildMarkerSchema);
    const legacy = decodeMarker({ app: "tianshu", version: "0.1.11" });
    assert.equal(legacy.version, "0.1.11");
    assert.isUndefined(legacy.updateFeedUrl);

    const localBuild = decodeMarker({
      app: "tianshu",
      version: "0.1.11",
      commit: COMMIT_A,
      buildSeq: 0,
      channel: "main",
      updateFeedUrl:
        "https://github.com/doctorllll/tianshu/releases/latest/download/latest-mac-arm64.json",
      releaseRepo: "doctorllll/tianshu",
    });
    assert.equal(localBuild.buildSeq, 0);
    assert.isTrue(
      TianshuMacUpdater.isNewerTianshuRelease(
        localBuild,
        makeManifest({ version: "0.1.11", commit: COMMIT_B, buildSeq: 1 }),
      ),
    );
    assert.isFalse(
      TianshuMacUpdater.isNewerTianshuRelease(
        localBuild,
        makeManifest({ version: "0.1.11", commit: COMMIT_A, buildSeq: 1 }),
      ),
    );

    const decodeManifest = Schema.decodeUnknownSync(TianshuMacUpdater.TianshuReleaseManifestSchema);
    assert.equal(decodeManifest(makeManifest()).buildSeq, 43);
    assert.throws(() => decodeManifest(makeManifest({ sha256: "not-a-sha" })));
    assert.throws(() => decodeManifest(makeManifest({ size: 0 })));
    assert.throws(() => decodeManifest(makeManifest({ buildSeq: 0 })));
    assert.throws(() => decodeManifest(makeManifest({ bundleId: "com.evil.app" as never })));
    assert.throws(() => decodeManifest(makeManifest({ platform: "linux" as never })));
    assert.throws(() => decodeManifest(makeManifest({ arch: "ia32" as never })));
    assert.equal(
      decodeManifest(
        makeManifest({
          platform: "win32",
          arch: "x64",
          zipFileName: "Tianshu-0.1.12-x64.exe",
        }),
      ).platform,
      "win32",
    );
  });

  it("resolves .app bundle paths and rejects DMG or AppTranslocation mounts", () => {
    assert.equal(
      TianshuMacUpdater.resolveMacAppBundlePath("/Applications/Tianshu.app/Contents/Resources/app"),
      "/Applications/Tianshu.app",
    );
    assert.equal(
      TianshuMacUpdater.resolveMacAppBundlePath("/Applications/Tianshu.app"),
      "/Applications/Tianshu.app",
    );
    assert.isNull(TianshuMacUpdater.resolveMacAppBundlePath("/Users/dev/agent-workbench"));

    assert.isNull(TianshuMacUpdater.validateUpdatableMacBundlePath("/Applications/Tianshu.app"));
    assert.equal(
      TianshuMacUpdater.validateUpdatableMacBundlePath("/Volumes/Tianshu/Tianshu.app"),
      "请先将天枢拖入「应用程序」目录后再更新。",
    );
    assert.equal(
      TianshuMacUpdater.validateUpdatableMacBundlePath(
        "/private/var/folders/xx/T/AppTranslocation/ABC/d/Tianshu.app",
      ),
      "请先将天枢拖入「应用程序」目录后再更新。",
    );
  });
});

describe("TianshuMacUpdater live operations", () => {
  it.live("reads valid build markers and returns none for missing or malformed files", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-marker-")),
      );
      try {
        const service = TianshuMacUpdater.makeTianshuMacUpdaterService({
          destroyAllWindows: Effect.void,
          exitApp: () => Effect.void,
        });
        assert.isTrue(Option.isNone(yield* service.readBuildMarker(tempDir)));

        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(tempDir, TianshuMacUpdater.TIANSHU_BUILD_MARKER_FILE),
            "{bad json",
            "utf8",
          ),
        );
        assert.isTrue(Option.isNone(yield* service.readBuildMarker(tempDir)));

        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(tempDir, TianshuMacUpdater.TIANSHU_BUILD_MARKER_FILE),
            JSON.stringify({ app: "tianshu", version: "0.1.11", buildSeq: 41 }),
            "utf8",
          ),
        );
        const marker = yield* service.readBuildMarker(tempDir);
        assert.isTrue(Option.isSome(marker));
        assert.equal(Option.getOrThrow(marker).buildSeq, 41);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
      }
    }),
  );

  it.live("blocks redirects to untrusted hosts during check and rejects SHA-256 mismatches", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-http-")),
      );
      const server = yield* Effect.promise(() =>
        startLocalServer((req, res) => {
          if (req.url === "/redirect-evil") {
            res.writeHead(302, { Location: "https://evil.example.com/latest-mac-arm64.json" });
            res.end();
            return;
          }
          if (req.url === "/zip") {
            res.writeHead(200, { "Content-Type": "application/zip" });
            res.end(Buffer.from("corrupted-bytes"));
            return;
          }
          res.writeHead(404);
          res.end();
        }),
      );
      try {
        const service = TianshuMacUpdater.makeTianshuMacUpdaterService({
          destroyAllWindows: Effect.void,
          exitApp: () => Effect.void,
        });

        const redirectExit = yield* service
          .check({
            marker: { app: "tianshu", version: "0.1.11", buildSeq: 41 },
            feedUrl: `${server.baseUrl}/redirect-evil`,
            allowLoopback: true,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(redirectExit));

        const badZip = Buffer.from("corrupted-bytes");
        const downloadExit = yield* service
          .download({
            manifest: makeManifest({
              zipUrl: `${server.baseUrl}/zip`,
              size: badZip.byteLength,
              sha256: VALID_SHA,
            }),
            baseDir: tempDir,
            allowLoopback: true,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(downloadExit));

        const stagingRoot = NodePath.join(tempDir, "updates", "staging");
        const entries = yield* Effect.promise(() =>
          NodeFSP.readdir(stagingRoot, { recursive: true }),
        );
        assert.isFalse(entries.some((entry) => String(entry).endsWith(".part")));
      } finally {
        yield* Effect.promise(() => server.close());
        yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
      }
    }),
  );

  it.live("downloads, verifies via ditto + plutil, rejects bad bundle ID, and cleans up", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-prepare-")),
      );
      const appsDir = NodePath.join(tempDir, "Apps");
      const baseDir = NodePath.join(tempDir, "base");
      const buildDir = NodePath.join(tempDir, "build");
      const goodSourceApp = NodePath.join(buildDir, "good", "Tianshu.app");
      const badSourceApp = NodePath.join(buildDir, "bad", "Tianshu.app");
      const installedApp = NodePath.join(appsDir, "Tianshu.app");
      const goodZipPath = NodePath.join(tempDir, "good.zip");
      const badZipPath = NodePath.join(tempDir, "bad.zip");

      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(appsDir, { recursive: true });
        await NodeFSP.mkdir(baseDir, { recursive: true });
        await createFakeAppBundle(installedApp, {
          bundleId: TianshuMacUpdater.TIANSHU_BUNDLE_ID,
          executableBody: "#!/bin/sh\nexit 0\n",
        });
        await createFakeAppBundle(goodSourceApp, {
          bundleId: TianshuMacUpdater.TIANSHU_BUNDLE_ID,
          executableBody: "#!/bin/sh\nexit 0\n",
        });
        await createFakeAppBundle(badSourceApp, {
          bundleId: "com.other.evil",
          executableBody: "#!/bin/sh\nexit 0\n",
        });
        await execFilePromise("/usr/bin/ditto", [
          "-c",
          "-k",
          "--keepParent",
          goodSourceApp,
          goodZipPath,
        ]);
        await execFilePromise("/usr/bin/ditto", [
          "-c",
          "-k",
          "--keepParent",
          badSourceApp,
          badZipPath,
        ]);
      });

      const goodZipBytes = yield* Effect.promise(() => NodeFSP.readFile(goodZipPath));
      const badZipBytes = yield* Effect.promise(() => NodeFSP.readFile(badZipPath));
      const server = yield* Effect.promise(() =>
        startLocalServer((req, res) => {
          if (req.url === "/good.zip") {
            res.writeHead(200, { "Content-Type": "application/zip" });
            res.end(goodZipBytes);
            return;
          }
          if (req.url === "/bad.zip") {
            res.writeHead(200, { "Content-Type": "application/zip" });
            res.end(badZipBytes);
            return;
          }
          res.writeHead(404);
          res.end();
        }),
      );

      try {
        const service = TianshuMacUpdater.makeTianshuMacUpdaterService({
          destroyAllWindows: Effect.void,
          exitApp: () => Effect.void,
        });

        const progressValues: number[] = [];
        const goodStaged = yield* service.download({
          manifest: makeManifest({
            zipUrl: `${server.baseUrl}/good.zip`,
            size: goodZipBytes.byteLength,
            sha256: sha256Hex(goodZipBytes),
          }),
          baseDir,
          allowLoopback: true,
          onProgress: (percent) => {
            progressValues.push(percent);
          },
        });
        assert.equal(progressValues.at(-1), 100);

        const prepared = yield* service.prepareInstall({
          staged: goodStaged,
          appPath: NodePath.join(installedApp, "Contents", "Resources", "app.asar"),
          baseDir,
        });
        assert.equal(prepared.targetAppPath, installedApp);
        assert.isTrue(NodeFS.existsSync(prepared.stagedAppPath));

        const badStaged = yield* service.download({
          manifest: makeManifest({
            version: "0.1.13",
            buildSeq: 44,
            zipUrl: `${server.baseUrl}/bad.zip`,
            size: badZipBytes.byteLength,
            sha256: sha256Hex(badZipBytes),
          }),
          baseDir,
          allowLoopback: true,
        });
        const badPrepareExit = yield* service
          .prepareInstall({
            staged: badStaged,
            appPath: installedApp,
            baseDir,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(badPrepareExit));

        const backupApp = NodePath.join(appsDir, ".Tianshu.app.prev");
        yield* Effect.promise(() => NodeFSP.mkdir(backupApp, { recursive: true }));

        yield* service.cleanupAfterStartup({ appPath: installedApp, baseDir, keepBackup: true });
        assert.isTrue(NodeFS.existsSync(backupApp));
        assert.isFalse(NodeFS.existsSync(NodePath.join(baseDir, "updates", "staging")));

        yield* service.cleanupAfterStartup({ appPath: installedApp, baseDir, keepBackup: false });
        assert.isFalse(NodeFS.existsSync(backupApp));
      } finally {
        yield* Effect.promise(() => server.close());
        yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
      }
    }),
  );

  it.live("swaps app atomically and rolls back when staged app is missing", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-swap-")),
      );
      try {
        const scriptPath = NodePath.join(tempDir, "apply-update.sh");
        const logPath = NodePath.join(tempDir, "apply-update.log");
        const appsDir = NodePath.join(tempDir, "Apps");
        const targetApp = NodePath.join(appsDir, "Tianshu.app");
        const stagedApp = NodePath.join(appsDir, ".Tianshu.app.new-test");
        const backupApp = NodePath.join(appsDir, ".Tianshu.app.prev");
        const newLaunchedMarker = NodePath.join(tempDir, "new-launched");
        const oldLaunchedMarker = NodePath.join(tempDir, "old-launched");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(appsDir, { recursive: true });
          await NodeFSP.writeFile(scriptPath, TianshuMacUpdater.buildDetachedSwapScript(), {
            encoding: "utf8",
            mode: 0o700,
          });
          await createFakeAppBundle(targetApp, {
            bundleId: TianshuMacUpdater.TIANSHU_BUNDLE_ID,
            executableBody: `#!/bin/sh\necho old > "${oldLaunchedMarker}"\n`,
          });
          await NodeFSP.writeFile(NodePath.join(targetApp, "marker"), "old", "utf8");
          await createFakeAppBundle(stagedApp, {
            bundleId: TianshuMacUpdater.TIANSHU_BUNDLE_ID,
            executableBody: `#!/bin/sh\necho new > "${newLaunchedMarker}"\n`,
          });
          await NodeFSP.writeFile(NodePath.join(stagedApp, "marker"), "new", "utf8");
        });

        const deadPid = "999999";
        const newWaiter = waitForFile(newLaunchedMarker);
        try {
          const swapCode = yield* Effect.promise(() =>
            runShellScript(scriptPath, [deadPid, targetApp, stagedApp, backupApp, logPath]),
          );
          assert.equal(swapCode, 0);
          yield* Effect.promise(() => newWaiter.promise);
        } finally {
          newWaiter.cancel();
        }
        assert.equal(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(targetApp, "marker"), "utf8")),
          "new",
        );
        assert.equal(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(backupApp, "marker"), "utf8")),
          "old",
        );

        // Now test rollback when stagedApp is missing.
        const missingStaged = NodePath.join(appsDir, ".Tianshu.app.missing");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(NodePath.join(targetApp, "marker"), "current", "utf8");
          await NodeFSP.writeFile(
            NodePath.join(targetApp, "Contents", "MacOS", "Tianshu"),
            `#!/bin/sh\necho rolled-back > "${oldLaunchedMarker}"\n`,
            { encoding: "utf8", mode: 0o755 },
          );
        });
        const oldWaiter = waitForFile(oldLaunchedMarker);
        try {
          const rollbackCode = yield* Effect.promise(() =>
            runShellScript(scriptPath, [deadPid, targetApp, missingStaged, backupApp, logPath]),
          );
          assert.equal(rollbackCode, 1);
          yield* Effect.promise(() => oldWaiter.promise);
        } finally {
          oldWaiter.cancel();
        }
        assert.equal(
          yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(targetApp, "marker"), "utf8")),
          "current",
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
      }
    }),
  );

  it.live("treats HTTP 404 before first release as up-to-date", () =>
    Effect.gen(function* () {
      const server = yield* Effect.promise(() =>
        startLocalServer((_req, res) => {
          res.writeHead(404);
          res.end("Not Found");
        }),
      );
      try {
        const service = TianshuMacUpdater.makeTianshuMacUpdaterService({
          destroyAllWindows: Effect.void,
          exitApp: () => Effect.void,
        });
        const result = yield* service.check({
          marker: { app: "tianshu", version: "0.1.11", buildSeq: 0, commit: COMMIT_A },
          feedUrl: `${server.baseUrl}/latest-mac-arm64.json`,
          allowLoopback: true,
        });
        assert.equal(result._tag, "up-to-date");
      } finally {
        yield* Effect.promise(() => server.close());
      }
    }),
  );

  it.live(
    "completes streaming downloads that outlive connectMs and aborts stalled downloads past idleMs",
    () =>
      Effect.gen(function* () {
        const tempDir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-stream-timeout-")),
        );
        const part1 = Buffer.from("chunk-one-payload-");
        const part2 = Buffer.from("chunk-two-payload");
        const fullPayload = Buffer.concat([part1, part2]);
        const openResponses: Array<NodeHttp.ServerResponse> = [];

        const server = yield* Effect.promise(() =>
          startLocalServer((req, res) => {
            if (req.url === "/slow-ok.zip") {
              res.writeHead(200, { "Content-Type": "application/zip" });
              res.write(part1);
              NodeChildProcess.execFile("/bin/sleep", ["0.45"], () => {
                if (!res.destroyed) {
                  res.end(part2);
                }
              });
              return;
            }
            if (req.url === "/stalled.zip") {
              openResponses.push(res);
              res.writeHead(200, { "Content-Type": "application/zip" });
              res.write(part1);
              return;
            }
            res.writeHead(404);
            res.end();
          }),
        );

        try {
          const service = TianshuMacUpdater.makeTianshuMacUpdaterService({
            destroyAllWindows: Effect.void,
            exitApp: () => Effect.void,
            downloadTimeouts: {
              connectMs: 250,
              idleMs: 1_500,
              totalMs: 5_000,
            },
          });

          const okManifest = makeManifest({
            zipUrl: `${server.baseUrl}/slow-ok.zip`,
            sha256: sha256Hex(fullPayload),
            size: fullPayload.byteLength,
          });
          const staged = yield* service.download({
            manifest: okManifest,
            baseDir: tempDir,
            allowLoopback: true,
          });
          assert.equal(
            yield* Effect.promise(() => NodeFSP.readFile(staged.zipPath, "utf8")),
            fullPayload.toString("utf8"),
          );

          const stalledManifest = makeManifest({
            zipUrl: `${server.baseUrl}/stalled.zip`,
            sha256: sha256Hex(fullPayload),
            size: fullPayload.byteLength,
          });
          const stalledService = TianshuMacUpdater.makeTianshuMacUpdaterService({
            destroyAllWindows: Effect.void,
            exitApp: () => Effect.void,
            downloadTimeouts: {
              connectMs: 5_000,
              idleMs: 40,
              totalMs: 5_000,
            },
          });
          const exit = yield* stalledService
            .download({
              manifest: stalledManifest,
              baseDir: tempDir,
              allowLoopback: true,
            })
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(exit));
        } finally {
          for (const res of openResponses) {
            res.destroy();
          }
          yield* Effect.promise(() => server.close());
          yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
        }
      }),
  );

  it.live("verifies Windows PE header and prepares detached NSIS swap script", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tianshu-win-update-")),
      );
      try {
        const service = TianshuMacUpdater.makeTianshuMacUpdaterService({
          destroyAllWindows: Effect.void,
          exitApp: () => Effect.void,
        });
        const goodExe = Buffer.concat([Buffer.from("MZ"), Buffer.from("fake-nsis-installer")]);
        const goodPath = NodePath.join(tempDir, "update-installer.exe");
        yield* Effect.promise(() => NodeFSP.writeFile(goodPath, goodExe));
        const winManifest = makeManifest({
          platform: "win32",
          arch: "x64",
          zipFileName: "Tianshu-0.1.12-x64.exe",
          zipUrl:
            "https://github.com/doctorllll/tianshu/releases/download/build-43/Tianshu-0.1.12-x64.exe",
          sha256: sha256Hex(goodExe),
          size: goodExe.byteLength,
        });
        const prepared = yield* service.prepareInstall({
          staged: {
            manifest: winManifest,
            displayVersion: "0.1.12+43",
            zipPath: goodPath,
            stagingDir: tempDir,
          },
          appPath: "C:\\Users\\test\\AppData\\Local\\Programs\\Tianshu\\Tianshu.exe",
          baseDir: tempDir,
        });
        assert.isTrue(prepared.scriptPath.endsWith("apply-update.cmd"));
        assert.equal(prepared.stagedAppPath, goodPath);
        assert.include(TianshuMacUpdater.buildWindowsSwapScript(), "/S --force-run");

        const badExe = Buffer.from("not-a-pe-file");
        const badPath = NodePath.join(tempDir, "bad-installer.exe");
        yield* Effect.promise(() => NodeFSP.writeFile(badPath, badExe));
        const badExit = yield* service
          .prepareInstall({
            staged: {
              manifest: {
                ...winManifest,
                sha256: sha256Hex(badExe),
                size: badExe.byteLength,
              },
              displayVersion: "0.1.12+43",
              zipPath: badPath,
              stagingDir: tempDir,
            },
            appPath: "C:\\Users\\test\\AppData\\Local\\Programs\\Tianshu\\Tianshu.exe",
            baseDir: tempDir,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(badExit));
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
      }
    }),
  );
});
