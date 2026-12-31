// @effect-diagnostics nodeBuiltinImport:off - Tests verify SHA-256 digests and CLI execution via Node builtins.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  buildTianshuReleaseManifest,
  DEFAULT_TIANSHU_RELEASE_REPO,
  sanitizeReleaseNotes,
  TIANSHU_BUNDLE_ID,
  TIANSHU_MANIFEST_SCHEMA_VERSION,
  TianshuManifestError,
  TianshuReleaseManifestSchema,
} from "./generate-tianshu-update-manifest.ts";

const VALID_COMMIT = "0123456789ABCDEF0123456789abcdef01234567";
const VALID_COMMIT_LOWER = VALID_COMMIT.toLowerCase();
const VALID_PUBLISHED_AT = "2026-12-30T10:00:00.000Z";
const SCRIPT_PATH = new URL("./generate-tianshu-update-manifest.ts", import.meta.url).pathname;
const decodeManifestJson = Schema.decodeEffect(Schema.fromJsonString(TianshuReleaseManifestSchema));

it.layer(NodeServices.layer)("generate-tianshu-update-manifest", (it) => {
  it("filters merge commits, deduplicates, truncates, and redacts sensitive text", () => {
    const subjects = [
      "Merge pull request #12 from example/topic",
      "Merge branch 'main' into feat/updater",
      "merge remote-tracking branch 'origin/main'",
      "  ",
      "feat(herdr): improve session recovery",
      "feat(herdr): improve session recovery",
      "fix(paths): avoid reading /Users/alice/private/config.json directly",
      "fix(win): normalize C:\\Users\\alice\\AppData\\Roaming\\app",
      "fix(home): expand ~/notes/todo.md safely",
      "fix(auth): contact maintainer@example.com or drop ghp_1234567890abcdefghijklmnopqrstuv",
      "chore(deps): bump @t3tools/web tooling",
      `docs(long): ${"a".repeat(250)}`,
    ];

    const notes = sanitizeReleaseNotes(subjects, 10);
    assert.deepStrictEqual(notes, [
      "feat(herdr): improve session recovery",
      "fix(paths): avoid reading [path] directly",
      "fix(win): normalize [path]",
      "fix(home): expand [path] safely",
      "fix(auth): contact [email] or drop [redacted]",
      "chore(deps): bump @t3tools/web tooling",
      `docs(long): ${"a".repeat(187)}…`,
    ]);

    assert.lengthOf(
      sanitizeReleaseNotes(
        Array.from({ length: 20 }, (_, i) => `feat: change ${i + 1}`),
        5,
      ),
      5,
    );
  });

  it.effect("builds a valid manifest with real SHA-256 and exact byte size", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "tianshu-manifest-test-" });
        const zipPath = path.join(tempDir, "Tianshu-0.1.11-arm64.zip");
        const payload = new TextEncoder().encode("PK\x03\x04tianshu-test-archive-payload");
        const expectedSha256 = NodeCrypto.createHash("sha256").update(payload).digest("hex");
        yield* fs.writeFile(zipPath, payload);

        const manifest = yield* Effect.promise(() =>
          buildTianshuReleaseManifest({
            zipPath,
            version: "0.1.11",
            commit: VALID_COMMIT,
            buildSeq: 42,
            releaseTag: "build-42",
            notes: [
              "Merge branch 'main'",
              "feat(updater): add direct GitHub release feed",
              "fix(menu): chain download and install",
            ],
            publishedAt: VALID_PUBLISHED_AT,
          }),
        );

        assert.deepStrictEqual(manifest, {
          schemaVersion: TIANSHU_MANIFEST_SCHEMA_VERSION,
          app: "tianshu",
          platform: "darwin",
          arch: "arm64",
          version: "0.1.11",
          commit: VALID_COMMIT_LOWER,
          buildSeq: 42,
          publishedAt: VALID_PUBLISHED_AT,
          zipFileName: "Tianshu-0.1.11-arm64.zip",
          zipUrl: `https://github.com/${DEFAULT_TIANSHU_RELEASE_REPO}/releases/download/build-42/Tianshu-0.1.11-arm64.zip`,
          sha256: expectedSha256,
          size: payload.byteLength,
          bundleId: TIANSHU_BUNDLE_ID,
          releaseNotes: [
            "feat(updater): add direct GitHub release feed",
            "fix(menu): chain download and install",
          ],
          releaseUrl: `https://github.com/${DEFAULT_TIANSHU_RELEASE_REPO}/releases/tag/build-42`,
        });
      }),
    ),
  );

  it.effect("rejects invalid inputs and upstream repository slugs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "tianshu-manifest-err-" });
        const zipPath = path.join(tempDir, "Tianshu-0.1.11-arm64.zip");
        const emptyZipPath = path.join(tempDir, "empty.zip");
        const nonZipPath = path.join(tempDir, "app.dmg");
        yield* fs.writeFileString(zipPath, "non-empty-zip-bytes");
        yield* fs.writeFileString(emptyZipPath, "");
        yield* fs.writeFileString(nonZipPath, "dmg-bytes");

        const base = {
          zipPath,
          version: "0.1.11",
          commit: VALID_COMMIT_LOWER,
          buildSeq: 1,
          releaseTag: "build-1",
          publishedAt: VALID_PUBLISHED_AT,
        };

        const cases: ReadonlyArray<Parameters<typeof buildTianshuReleaseManifest>[0]> = [
          { ...base, zipPath: emptyZipPath },
          { ...base, zipPath: nonZipPath },
          { ...base, version: "invalid" },
          { ...base, commit: "abc123" },
          { ...base, buildSeq: 0 },
          { ...base, releaseTag: "build/1" },
          { ...base, repo: "pingdotgg/t3code" },
          { ...base, publishedAt: "not-a-date" },
        ];

        for (const testCase of cases) {
          const failure = yield* Effect.flip(
            Effect.tryPromise({
              try: () => buildTianshuReleaseManifest(testCase),
              catch: (cause) =>
                new TianshuManifestError({
                  message: cause instanceof Error ? cause.message : String(cause),
                  cause,
                }),
            }),
          );
          assert.instanceOf(failure, TianshuManifestError);
        }
      }),
    ),
  );

  it.effect("writes a schema-valid manifest via CLI flags and fails on invalid repo", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "tianshu-manifest-cli-" });
        const zipPath = path.join(tempDir, "Tianshu-0.1.11-arm64.zip");
        const outPath = path.join(tempDir, "nested", "latest-mac-arm64.json");
        const notesPath = path.join(tempDir, "notes.txt");
        const bytes = new TextEncoder().encode("cli-fixture-archive");
        const expectedSha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");

        yield* fs.writeFile(zipPath, bytes);
        yield* fs.writeFileString(
          notesPath,
          ["Merge pull request #9 from topic", "feat(ci): add release pipeline"].join("\n"),
        );

        const okChild = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [
            SCRIPT_PATH,
            "--zip",
            zipPath,
            "--out",
            outPath,
            "--version",
            "0.1.11",
            "--commit",
            VALID_COMMIT_LOWER,
            "--build-seq",
            "9",
            "--release-tag",
            "build-9",
            "--repo",
            "doctorllll/tianshu",
            "--notes-file",
            notesPath,
            "--notes",
            "fix(notes): include inline note",
            "--published-at",
            VALID_PUBLISHED_AT,
          ]),
        );
        const [okStderr, okExitCode] = yield* Effect.all(
          [okChild.stderr.pipe(Stream.decodeText, Stream.mkString), okChild.exitCode],
          { concurrency: "unbounded" },
        );
        assert.equal(Number(okExitCode), 0, okStderr);

        const rawManifest = yield* fs.readFileString(outPath);
        const decoded = yield* decodeManifestJson(rawManifest);
        assert.equal(decoded.sha256, expectedSha256);
        assert.equal(decoded.size, bytes.byteLength);
        assert.deepStrictEqual(decoded.releaseNotes, [
          "feat(ci): add release pipeline",
          "fix(notes): include inline note",
        ]);

        const exePath = path.join(tempDir, "Tianshu-0.1.11-x64.exe");
        const exeBytes = new TextEncoder().encode("MZ-windows-nsis-installer-fixture");
        yield* fs.writeFile(exePath, exeBytes);
        const winManifest = yield* Effect.promise(() =>
          buildTianshuReleaseManifest({
            zipPath: exePath,
            platform: "win32",
            arch: "x64",
            version: "0.1.11",
            commit: VALID_COMMIT_LOWER,
            buildSeq: 9,
            releaseTag: "build-9",
            publishedAt: VALID_PUBLISHED_AT,
          }),
        );
        assert.equal(winManifest.platform, "win32");
        assert.equal(winManifest.arch, "x64");
        assert.equal(winManifest.zipFileName, "Tianshu-0.1.11-x64.exe");
        assert.equal(
          winManifest.zipUrl,
          `https://github.com/${DEFAULT_TIANSHU_RELEASE_REPO}/releases/download/build-9/Tianshu-0.1.11-x64.exe`,
        );

        const badChild = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [
            SCRIPT_PATH,
            "--zip",
            zipPath,
            "--out",
            path.join(tempDir, "bad.json"),
            "--version",
            "0.1.11",
            "--commit",
            VALID_COMMIT_LOWER,
            "--build-seq",
            "9",
            "--release-tag",
            "build-9",
            "--repo",
            "pingdotgg/t3code",
          ]),
        );
        const badExitCode = yield* badChild.exitCode;
        assert.notEqual(Number(badExitCode), 0);
      }),
    ),
  );
});
