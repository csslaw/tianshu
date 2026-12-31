// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalTimers:off -- macOS direct updater needs Node child_process/crypto/fs/stream for ditto extraction, streaming SHA-256, detached .app swapping, and fetch with separate connect/idle/total AbortController timers plus redirected response.url allowlist checks.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";

export const TIANSHU_BUNDLE_ID = "io.github.doctorllll.tianshu";
export const TIANSHU_BUILD_MARKER_FILE = "tianshu-build.json";
export const TIANSHU_RELEASE_REPO = "doctorllll/tianshu";
const TIANSHU_MANIFEST_FILE = "latest-mac-arm64.json";
const TIANSHU_WIN_MANIFEST_FILE = "latest-win-x64.json";

export function resolveTianshuManifestFile(platform: NodeJS.Platform, _arch?: string): string {
  return platform === "win32" ? TIANSHU_WIN_MANIFEST_FILE : TIANSHU_MANIFEST_FILE;
}

const TIANSHU_RELEASES_PATH_PREFIX = "/doctorllll/tianshu/releases/";
const ALLOWED_GITHUB_ASSET_HOSTS = new Set([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
const CHECK_FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_CONNECT_TIMEOUT_MS = 30_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const DOWNLOAD_TOTAL_TIMEOUT_MS = 20 * 60_000;
const DOWNLOAD_PROGRESS_MIN_INTERVAL_MS = 150;
const SWAP_SCRIPT_FILE_NAME = "apply-update.sh";
const WIN_SWAP_SCRIPT_FILE_NAME = "apply-update.cmd";
const SWAP_LOG_FILE_NAME = "apply-update.log";
const BACKUP_APP_NAME = ".Tianshu.app.prev";
const STRIPPED_ENV_PREFIXES = ["T3CODE_", "T3_", "ANTIGRAVITY_", "AGY_"] as const;

export const TianshuBuildMarkerSchema = Schema.Struct({
  app: Schema.Literal("tianshu"),
  version: Schema.String,
  commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/i))),
  buildSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  channel: Schema.optionalKey(Schema.String),
  updateFeedUrl: Schema.optionalKey(Schema.String),
  releaseRepo: Schema.optionalKey(Schema.String),
});
export type TianshuBuildMarker = typeof TianshuBuildMarkerSchema.Type;

export const TianshuReleaseManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  app: Schema.Literal("tianshu"),
  platform: Schema.Literals(["darwin", "win32"]),
  arch: Schema.Literals(["arm64", "x64"]),
  version: Schema.String,
  commit: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/i)),
  buildSeq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  publishedAt: Schema.String,
  zipFileName: Schema.String,
  zipUrl: Schema.String,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  size: Schema.Int.check(Schema.isGreaterThan(0)),
  bundleId: Schema.Literal(TIANSHU_BUNDLE_ID),
  releaseNotes: Schema.Array(Schema.String),
  releaseUrl: Schema.String,
});
export type TianshuReleaseManifest = typeof TianshuReleaseManifestSchema.Type;

const decodeBuildMarkerJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TianshuBuildMarkerSchema),
);
const decodeManifest = Schema.decodeUnknownEffect(TianshuReleaseManifestSchema);
const decodeInfoPlistJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      CFBundleIdentifier: Schema.optionalKey(Schema.String),
    }),
  ),
);

export class TianshuUpdateError extends Schema.TaggedError<TianshuUpdateError>()(
  "TianshuUpdateError",
  {
    phase: Schema.Literals(["check", "download", "preflight", "extract", "verify", "swap"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export type TianshuCheckResult =
  | {
      readonly _tag: "update-available";
      readonly manifest: TianshuReleaseManifest;
      readonly displayVersion: string;
    }
  | {
      readonly _tag: "up-to-date";
      readonly manifest?: TianshuReleaseManifest;
    };

export interface TianshuStagedDownload {
  readonly manifest: TianshuReleaseManifest;
  readonly displayVersion: string;
  readonly zipPath: string;
  readonly stagingDir: string;
}

export interface TianshuPreparedInstall {
  readonly manifest: TianshuReleaseManifest;
  readonly displayVersion: string;
  readonly targetAppPath: string;
  readonly stagedAppPath: string;
  readonly backupAppPath: string;
  readonly scriptPath: string;
  readonly logFilePath: string;
}

export interface TianshuMacUpdaterService {
  readonly readBuildMarker: (
    resourcesPath: string,
  ) => Effect.Effect<Option.Option<TianshuBuildMarker>>;
  readonly check: (args: {
    readonly marker: TianshuBuildMarker;
    readonly feedUrl: string;
    readonly allowLoopback: boolean;
    readonly expectedPlatform?: NodeJS.Platform;
  }) => Effect.Effect<TianshuCheckResult, TianshuUpdateError>;
  readonly download: (args: {
    readonly manifest: TianshuReleaseManifest;
    readonly baseDir: string;
    readonly allowLoopback: boolean;
    readonly onProgress?: (percent: number) => void;
  }) => Effect.Effect<TianshuStagedDownload, TianshuUpdateError>;
  readonly prepareInstall: (args: {
    readonly staged: TianshuStagedDownload;
    readonly appPath: string;
    readonly baseDir: string;
  }) => Effect.Effect<TianshuPreparedInstall, TianshuUpdateError>;
  readonly launchSwapAndExit: (
    prepared: TianshuPreparedInstall,
  ) => Effect.Effect<void, TianshuUpdateError>;
  readonly cleanupAfterStartup: (args: {
    readonly appPath: string;
    readonly baseDir: string;
    readonly keepBackup: boolean;
  }) => Effect.Effect<void>;
}

export class TianshuMacUpdater extends Context.Service<
  TianshuMacUpdater,
  TianshuMacUpdaterService
>()("@t3tools/desktop/updates/TianshuMacUpdater") {}

export function formatTianshuBuildVersion(input: {
  readonly version: string;
  readonly buildSeq?: number | undefined;
}): string {
  return input.buildSeq !== undefined && input.buildSeq > 0
    ? `${input.version}+${input.buildSeq}`
    : input.version;
}

export function isNewerTianshuRelease(
  current: Pick<TianshuBuildMarker, "version" | "commit" | "buildSeq">,
  remote: Pick<TianshuReleaseManifest, "version" | "commit" | "buildSeq">,
): boolean {
  if (
    current.commit !== undefined &&
    remote.commit !== undefined &&
    current.commit.toLowerCase() === remote.commit.toLowerCase()
  ) {
    return false;
  }
  const versionOrder = compareSemverVersions(remote.version, current.version);
  if (versionOrder !== 0) {
    return versionOrder > 0;
  }
  return remote.buildSeq > (current.buildSeq ?? 0);
}

function parseUrlSafe(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function isAllowedLoopbackHttpUrl(parsed: URL): boolean {
  if (parsed.protocol !== "http:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost") return false;
  return /^[1-9]\d{0,4}$/.test(parsed.port);
}

export function validateTianshuFeedUrl(rawUrl: string, allowLoopback = false): boolean {
  const parsed = parseUrlSafe(rawUrl);
  if (!parsed) return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.protocol === "http:") {
    return allowLoopback && isAllowedLoopbackHttpUrl(parsed);
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname.toLowerCase() !== "github.com") return false;
  return parsed.pathname.toLowerCase().startsWith(TIANSHU_RELEASES_PATH_PREFIX);
}

export function validateTianshuZipUrl(rawUrl: string, allowLoopback = false): boolean {
  if (validateTianshuFeedUrl(rawUrl, allowLoopback)) return true;
  const parsed = parseUrlSafe(rawUrl);
  if (!parsed) return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.protocol !== "https:") return false;
  return ALLOWED_GITHUB_ASSET_HOSTS.has(parsed.hostname.toLowerCase());
}

export function resolveMacAppBundlePath(appPath: string): string | null {
  let current = NodePath.posix.resolve(appPath);
  for (;;) {
    const base = NodePath.posix.basename(current);
    if (base.endsWith(".app") && base !== ".app") {
      return current;
    }
    const parent = NodePath.posix.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function validateUpdatableMacBundlePath(bundlePath: string): string | null {
  if (
    bundlePath === "/Volumes" ||
    bundlePath.startsWith("/Volumes/") ||
    bundlePath.includes("/AppTranslocation/")
  ) {
    return "请先将天枢拖入「应用程序」目录后再更新。";
  }
  return null;
}

export function buildDetachedSwapScript(): string {
  return `#!/bin/sh
set -u

OLD_PID="$1"
TARGET_APP="$2"
STAGED_APP="$3"
BACKUP_APP="$4"
LOG_FILE="$5"

mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
exec >>"$LOG_FILE" 2>&1

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Starting Tianshu swap: pid=$OLD_PID target=$TARGET_APP staged=$STAGED_APP backup=$BACKUP_APP"

if [ -z "$OLD_PID" ] || [ -z "$TARGET_APP" ] || [ -z "$STAGED_APP" ] || [ -z "$BACKUP_APP" ]; then
  echo "Invalid swap arguments"
  exit 1
fi

WAIT_COUNT=0
while kill -0 "$OLD_PID" 2>/dev/null; do
  if [ "$WAIT_COUNT" -ge 150 ]; then
    echo "Timed out waiting for process $OLD_PID to exit"
    rm -rf "$STAGED_APP"
    exit 1
  fi
  sleep 0.2
  WAIT_COUNT=$((WAIT_COUNT + 1))
done

rm -rf "$BACKUP_APP"
if ! mv "$TARGET_APP" "$BACKUP_APP"; then
  echo "Failed to move current app to backup"
  rm -rf "$STAGED_APP"
  exit 1
fi

if ! mv "$STAGED_APP" "$TARGET_APP"; then
  echo "Failed to move staged app into place; rolling back"
  mv "$BACKUP_APP" "$TARGET_APP" || echo "CRITICAL: rollback move failed"
  if [ -x "$TARGET_APP/Contents/MacOS/Tianshu" ]; then
    nohup "$TARGET_APP/Contents/MacOS/Tianshu" >/dev/null 2>&1 </dev/null &
  fi
  exit 1
fi

xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true

if [ ! -x "$TARGET_APP/Contents/MacOS/Tianshu" ]; then
  echo "Swapped app binary missing or not executable; rolling back"
  mv "$TARGET_APP" "$STAGED_APP" 2>/dev/null || rm -rf "$TARGET_APP"
  mv "$BACKUP_APP" "$TARGET_APP" || echo "CRITICAL: rollback move failed"
  if [ -x "$TARGET_APP/Contents/MacOS/Tianshu" ]; then
    nohup "$TARGET_APP/Contents/MacOS/Tianshu" >/dev/null 2>&1 </dev/null &
  fi
  exit 1
fi

echo "Swap complete; launching $TARGET_APP/Contents/MacOS/Tianshu"
nohup "$TARGET_APP/Contents/MacOS/Tianshu" >/dev/null 2>&1 </dev/null &
exit 0
`;
}

export function buildWindowsSwapScript(): string {
  return `@echo off
setlocal
set "OLD_PID=%~1"
set "INSTALLER=%~2"
set "LOG_FILE=%~3"

if "%OLD_PID%"=="" exit /b 1
if "%INSTALLER%"=="" exit /b 1

echo [%DATE% %TIME%] Starting Tianshu Windows update: pid=%OLD_PID% installer=%INSTALLER% >> "%LOG_FILE%" 2>&1

set /a WAIT_COUNT=0
:wait_loop
tasklist /FI "PID eq %OLD_PID%" /NH 2>nul | findstr /R /C:" %OLD_PID% " >nul 2>&1
if errorlevel 1 goto run_installer
if %WAIT_COUNT% GEQ 30 (
  echo Timed out waiting for PID %OLD_PID% to exit >> "%LOG_FILE%" 2>&1
  exit /b 1
)
set /a WAIT_COUNT+=1
ping -n 2 127.0.0.1 >nul
goto wait_loop

:run_installer
echo [%DATE% %TIME%] Launching silent NSIS upgrade >> "%LOG_FILE%" 2>&1
"%INSTALLER%" /S --force-run >> "%LOG_FILE%" 2>&1
exit /b %ERRORLEVEL%
`;
}

function sanitizePathSegment(value: string): string {
  return value.replace(/[^0-9A-Za-z._-]/g, "_").slice(0, 64) || "unknown";
}

function buildSwapEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (key === "ELECTRON_RUN_AS_NODE") continue;
    if (STRIPPED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

function execFileStdout(
  file: string,
  args: ReadonlyArray<string>,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      file,
      [...args],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

async function computeFileSha256(filePath: string): Promise<{
  readonly sha256: string;
  readonly size: number;
}> {
  const hash = NodeCrypto.createHash("sha256");
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = NodeFS.createReadStream(filePath);
    stream.on("data", (chunk) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.byteLength;
      hash.update(buffer);
    });
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return { sha256: hash.digest("hex"), size };
}

async function findTianshuAppBundle(rootDir: string): Promise<string | null> {
  const entries = await NodeFSP.readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "Tianshu.app") {
      return NodePath.join(rootDir, entry.name);
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "__MACOSX" || entry.name.endsWith(".app")) continue;
    const nested = await findTianshuAppBundle(NodePath.join(rootDir, entry.name));
    if (nested) return nested;
  }
  return null;
}

const isTianshuUpdateError = Schema.is(TianshuUpdateError);

function toTianshuError(
  phase: TianshuUpdateError["phase"],
  fallbackMessage: string,
  cause: unknown,
): TianshuUpdateError {
  if (isTianshuUpdateError(cause)) {
    return cause;
  }
  return new TianshuUpdateError({
    phase,
    message: fallbackMessage,
    cause,
  });
}

async function fetchManifestJson(feedUrl: string, allowLoopback: boolean): Promise<unknown> {
  const response = await fetch(feedUrl, {
    method: "GET",
    redirect: "follow",
    signal: AbortSignal.timeout(CHECK_FETCH_TIMEOUT_MS),
    headers: {
      Accept: "application/json",
      "Cache-Control": "no-cache",
    },
  });
  const finalUrl = response.url || feedUrl;
  if (!validateTianshuZipUrl(finalUrl, allowLoopback)) {
    throw new TianshuUpdateError({
      phase: "check",
      message: "天枢更新清单重定向到了不被信任的地址。",
    });
  }
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new TianshuUpdateError({
      phase: "check",
      message: `检查更新失败（HTTP ${response.status}）。`,
    });
  }
  return (await response.json()) as unknown;
}

export interface TianshuDownloadTimeouts {
  readonly connectMs?: number;
  readonly idleMs?: number;
  readonly totalMs?: number;
}

async function downloadZipWithVerification(args: {
  readonly manifest: TianshuReleaseManifest;
  readonly baseDir: string;
  readonly allowLoopback: boolean;
  readonly onProgress?: (percent: number) => void;
  readonly timeouts?: TianshuDownloadTimeouts;
}): Promise<TianshuStagedDownload> {
  const { manifest, baseDir, allowLoopback, onProgress, timeouts } = args;
  const connectMs = timeouts?.connectMs ?? DOWNLOAD_CONNECT_TIMEOUT_MS;
  const idleMs = timeouts?.idleMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
  const totalMs = timeouts?.totalMs ?? DOWNLOAD_TOTAL_TIMEOUT_MS;
  if (!validateTianshuZipUrl(manifest.zipUrl, allowLoopback)) {
    throw new TianshuUpdateError({
      phase: "download",
      message: "更新包下载地址不在允许列表中。",
    });
  }

  const safeVersion = sanitizePathSegment(formatTianshuBuildVersion(manifest));
  const shortSha = manifest.sha256.slice(0, 12);
  const stagingDir = NodePath.join(baseDir, "updates", "staging", `${safeVersion}-${shortSha}`);
  const artifactBaseName = manifest.platform === "win32" ? "update-installer.exe" : "update.zip";
  const partPath = NodePath.join(stagingDir, `${artifactBaseName}.part`);
  const zipPath = NodePath.join(stagingDir, artifactBaseName);

  await NodeFSP.mkdir(stagingDir, { recursive: true });
  await NodeFSP.rm(partPath, { force: true });

  const controller = new AbortController();
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (connectTimer !== undefined) {
      clearTimeout(connectTimer);
      connectTimer = undefined;
    }
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (totalTimer !== undefined) {
      clearTimeout(totalTimer);
      totalTimer = undefined;
    }
  };

  try {
    connectTimer = setTimeout(() => {
      controller.abort(
        new TianshuUpdateError({
          phase: "download",
          message: "连接更新服务器超时，请稍后重试。",
        }),
      );
    }, connectMs);

    const response = await fetch(manifest.zipUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
    });
    clearTimeout(connectTimer);
    connectTimer = undefined;

    const finalUrl = response.url || manifest.zipUrl;
    if (!validateTianshuZipUrl(finalUrl, allowLoopback)) {
      throw new TianshuUpdateError({
        phase: "download",
        message: "更新包下载重定向到了不被信任的地址。",
      });
    }
    if (!response.ok || !response.body) {
      throw new TianshuUpdateError({
        phase: "download",
        message: `下载更新包失败（HTTP ${response.status}）。`,
      });
    }

    const hash = NodeCrypto.createHash("sha256");
    const writer = NodeFS.createWriteStream(partPath);
    let receivedBytes = 0;
    let lastProgressAt = -DOWNLOAD_PROGRESS_MIN_INTERVAL_MS;
    let lastProgressPercent = -1;

    const reportProgress = (force = false) => {
      if (!onProgress) return;
      const rawPercent = Math.min(100, Math.floor((receivedBytes / manifest.size) * 100));
      const now = performance.now();
      if (
        force ||
        rawPercent === 100 ||
        (rawPercent !== lastProgressPercent &&
          now - lastProgressAt >= DOWNLOAD_PROGRESS_MIN_INTERVAL_MS)
      ) {
        lastProgressAt = now;
        lastProgressPercent = rawPercent;
        onProgress(rawPercent);
      }
    };

    const readable = NodeStream.Readable.fromWeb(
      response.body as Parameters<typeof NodeStream.Readable.fromWeb>[0],
    );

    const armIdleTimer = () => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        const timeoutError = new TianshuUpdateError({
          phase: "download",
          message: "下载更新包中断（长时间无数据），请稍后重试。",
        });
        readable.destroy(timeoutError);
        controller.abort(timeoutError);
      }, idleMs);
    };

    totalTimer = setTimeout(() => {
      const timeoutError = new TianshuUpdateError({
        phase: "download",
        message: "下载更新包总时长超时，请检查网络后重试。",
      });
      readable.destroy(timeoutError);
      controller.abort(timeoutError);
    }, totalMs);
    armIdleTimer();

    await new Promise<void>((resolve, reject) => {
      readable.on("data", (chunk: Buffer | string) => {
        armIdleTimer();
        const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        receivedBytes += buffer.byteLength;
        if (receivedBytes > manifest.size) {
          readable.destroy(
            new TianshuUpdateError({
              phase: "verify",
              message: "下载的更新包大小超出清单声明。",
            }),
          );
          return;
        }
        hash.update(buffer);
        reportProgress();
      });
      readable.on("error", (error) => {
        writer.destroy();
        reject(error);
      });
      writer.on("error", (error) => {
        readable.destroy();
        reject(error);
      });
      writer.on("finish", () => resolve());
      readable.pipe(writer);
    });

    if (receivedBytes !== manifest.size) {
      throw new TianshuUpdateError({
        phase: "verify",
        message: "下载的更新包大小与清单不符，已放弃安装。",
      });
    }

    const digest = hash.digest("hex");
    if (digest !== manifest.sha256) {
      throw new TianshuUpdateError({
        phase: "verify",
        message: "更新包 SHA-256 校验失败，已放弃安装。",
      });
    }

    await NodeFSP.rename(partPath, zipPath);
    reportProgress(true);

    return {
      manifest,
      displayVersion: formatTianshuBuildVersion(manifest),
      zipPath,
      stagingDir,
    };
  } catch (error) {
    await NodeFSP.rm(partPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    clearTimers();
  }
}

export function makeTianshuMacUpdaterService(options: {
  readonly destroyAllWindows: Effect.Effect<void>;
  readonly exitApp: (code: number) => Effect.Effect<void>;
  readonly downloadTimeouts?: TianshuDownloadTimeouts;
}): TianshuMacUpdaterService {
  const readBuildMarker: TianshuMacUpdaterService["readBuildMarker"] = (resourcesPath) =>
    Effect.tryPromise({
      try: () => NodeFSP.readFile(NodePath.join(resourcesPath, TIANSHU_BUILD_MARKER_FILE), "utf8"),
      catch: (cause) => toTianshuError("preflight", "无法读取构建标记文件。", cause),
    }).pipe(
      Effect.flatMap((raw) => decodeBuildMarkerJson(raw)),
      Effect.option,
    );

  const check: TianshuMacUpdaterService["check"] = Effect.fn("TianshuMacUpdater.check")(function* ({
    marker,
    feedUrl,
    allowLoopback,
    expectedPlatform,
  }) {
    if (!validateTianshuFeedUrl(feedUrl, allowLoopback)) {
      return yield* new TianshuUpdateError({
        phase: "check",
        message: "天枢更新源地址不在允许列表中。",
      });
    }

    const rawJson = yield* Effect.tryPromise({
      try: () => fetchManifestJson(feedUrl, allowLoopback),
      catch: (cause) => toTianshuError("check", "检查更新失败，请稍后重试。", cause),
    });
    if (rawJson === null) {
      return { _tag: "up-to-date" as const };
    }

    const manifest = yield* decodeManifest(rawJson).pipe(
      Effect.mapError(
        (cause) =>
          new TianshuUpdateError({
            phase: "check",
            message: "更新清单格式无效，无法应用。",
            cause,
          }),
      ),
    );

    const targetPlatform = expectedPlatform ?? "darwin";
    if (manifest.platform !== targetPlatform) {
      return yield* new TianshuUpdateError({
        phase: "check",
        message: "更新清单平台与当前系统不匹配，已拒绝应用。",
      });
    }

    if (!validateTianshuZipUrl(manifest.zipUrl, allowLoopback)) {
      return yield* new TianshuUpdateError({
        phase: "check",
        message: "更新包下载地址不在允许列表中。",
      });
    }

    if (!isNewerTianshuRelease(marker, manifest)) {
      return { _tag: "up-to-date" as const, manifest };
    }

    return {
      _tag: "update-available" as const,
      manifest,
      displayVersion: formatTianshuBuildVersion(manifest),
    };
  });

  const download: TianshuMacUpdaterService["download"] = ({
    manifest,
    baseDir,
    allowLoopback,
    onProgress,
  }) =>
    Effect.tryPromise({
      try: () =>
        downloadZipWithVerification({
          manifest,
          baseDir,
          allowLoopback,
          ...(onProgress === undefined ? {} : { onProgress }),
          ...(options.downloadTimeouts === undefined ? {} : { timeouts: options.downloadTimeouts }),
        }),
      catch: (cause) => toTianshuError("download", "下载更新包失败，请稍后重试。", cause),
    });

  const prepareInstall: TianshuMacUpdaterService["prepareInstall"] = ({
    staged,
    appPath,
    baseDir,
  }) =>
    Effect.tryPromise({
      try: async () => {
        if (staged.manifest.platform === "win32") {
          const checksum = await computeFileSha256(staged.zipPath).catch((cause) => {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "无法读取已下载的安装包。",
              cause,
            });
          });
          if (
            checksum.size !== staged.manifest.size ||
            checksum.sha256 !== staged.manifest.sha256
          ) {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "已下载的安装包校验失败，请重新下载。",
            });
          }
          const fd = await NodeFSP.open(staged.zipPath, "r");
          try {
            const header = Buffer.alloc(2);
            const { bytesRead } = await fd.read(header, 0, 2, 0);
            if (bytesRead < 2 || header[0] !== 0x4d || header[1] !== 0x5a) {
              throw new TianshuUpdateError({
                phase: "verify",
                message: "已下载的文件不是有效的 Windows 安装程序。",
              });
            }
          } finally {
            await fd.close();
          }
          const updatesDir = NodePath.join(baseDir, "updates");
          await NodeFSP.mkdir(updatesDir, { recursive: true });
          return {
            manifest: staged.manifest,
            displayVersion: staged.displayVersion,
            targetAppPath: appPath,
            stagedAppPath: staged.zipPath,
            backupAppPath: "",
            scriptPath: NodePath.join(updatesDir, WIN_SWAP_SCRIPT_FILE_NAME),
            logFilePath: NodePath.join(updatesDir, SWAP_LOG_FILE_NAME),
          };
        }

        const targetAppPath = resolveMacAppBundlePath(appPath);
        if (!targetAppPath) {
          throw new TianshuUpdateError({
            phase: "preflight",
            message: "未找到当前运行的天枢应用包，无法自动更新。",
          });
        }

        const bundlePathError = validateUpdatableMacBundlePath(targetAppPath);
        if (bundlePathError !== null) {
          throw new TianshuUpdateError({
            phase: "preflight",
            message: bundlePathError,
          });
        }

        const parentDir = NodePath.dirname(targetAppPath);
        try {
          await NodeFSP.access(parentDir, NodeFS.constants.W_OK | NodeFS.constants.X_OK);
        } catch (cause) {
          throw new TianshuUpdateError({
            phase: "preflight",
            message: "当前安装目录没有写入权限，请将天枢移至「应用程序」目录后再更新。",
            cause,
          });
        }

        const checksum = await computeFileSha256(staged.zipPath).catch((cause) => {
          throw new TianshuUpdateError({
            phase: "verify",
            message: "无法读取已下载的更新包。",
            cause,
          });
        });
        if (checksum.size !== staged.manifest.size || checksum.sha256 !== staged.manifest.sha256) {
          throw new TianshuUpdateError({
            phase: "verify",
            message: "已下载的更新包校验失败，请重新下载。",
          });
        }

        const extractDir = NodePath.join(
          baseDir,
          "updates",
          `extract-${process.pid}-${NodeCrypto.randomUUID().slice(0, 8)}`,
        );
        const stagedAppPath = NodePath.join(parentDir, `.Tianshu.app.new-${process.pid}`);
        const backupAppPath = NodePath.join(parentDir, BACKUP_APP_NAME);
        const updatesDir = NodePath.join(baseDir, "updates");

        await NodeFSP.mkdir(extractDir, { recursive: true });
        await NodeFSP.mkdir(updatesDir, { recursive: true });
        await NodeFSP.rm(stagedAppPath, { recursive: true, force: true });

        try {
          await execFileStdout("/usr/bin/ditto", ["-xk", staged.zipPath, extractDir]).catch(
            (cause) => {
              throw new TianshuUpdateError({
                phase: "extract",
                message: "解压更新包失败。",
                cause,
              });
            },
          );

          const extractedAppPath = await findTianshuAppBundle(extractDir);
          if (!extractedAppPath) {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "更新包中未找到 Tianshu.app。",
            });
          }

          await execFileStdout("/usr/bin/xattr", [
            "-dr",
            "com.apple.quarantine",
            extractedAppPath,
          ]).catch(() => undefined);

          const infoPlistPath = NodePath.join(extractedAppPath, "Contents", "Info.plist");
          const plistResult = await execFileStdout("/usr/bin/plutil", [
            "-convert",
            "json",
            "-o",
            "-",
            infoPlistPath,
          ]).catch((cause) => {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "无法读取新版本的 Info.plist。",
              cause,
            });
          });

          let bundleId: string | undefined;
          try {
            bundleId = decodeInfoPlistJson(plistResult.stdout).CFBundleIdentifier;
          } catch (cause) {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "新版本 Info.plist 格式无效。",
              cause,
            });
          }

          if (bundleId !== TIANSHU_BUNDLE_ID) {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "新版本应用标识（Bundle ID）校验失败，已拒绝安装。",
            });
          }

          const executablePath = NodePath.join(extractedAppPath, "Contents", "MacOS", "Tianshu");
          try {
            await NodeFSP.access(executablePath, NodeFS.constants.X_OK);
          } catch (cause) {
            throw new TianshuUpdateError({
              phase: "verify",
              message: "新版本可执行文件缺失或不可执行。",
              cause,
            });
          }

          await NodeFSP.rename(extractedAppPath, stagedAppPath).catch((cause) => {
            throw new TianshuUpdateError({
              phase: "extract",
              message: "无法将新版本移动到安装目录。",
              cause,
            });
          });

          return {
            manifest: staged.manifest,
            displayVersion: staged.displayVersion,
            targetAppPath,
            stagedAppPath,
            backupAppPath,
            scriptPath: NodePath.join(updatesDir, SWAP_SCRIPT_FILE_NAME),
            logFilePath: NodePath.join(updatesDir, SWAP_LOG_FILE_NAME),
          };
        } finally {
          await NodeFSP.rm(extractDir, { recursive: true, force: true }).catch(() => undefined);
        }
      },
      catch: (cause) => toTianshuError("preflight", "准备安装更新失败。", cause),
    });

  const launchSwapAndExit: TianshuMacUpdaterService["launchSwapAndExit"] = Effect.fn(
    "TianshuMacUpdater.launchSwapAndExit",
  )(function* (prepared) {
    yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(NodePath.dirname(prepared.scriptPath), { recursive: true });
        if (prepared.manifest.platform === "win32") {
          await NodeFSP.writeFile(prepared.scriptPath, buildWindowsSwapScript(), {
            encoding: "utf8",
          });
          const swapEnv = buildSwapEnvironment(process.env);
          const comspec = swapEnv.ComSpec || swapEnv.COMSPEC || "cmd.exe";
          const child = NodeChildProcess.spawn(
            comspec,
            [
              "/d",
              "/c",
              prepared.scriptPath,
              String(process.pid),
              prepared.stagedAppPath,
              prepared.logFilePath,
            ],
            {
              detached: true,
              windowsHide: true,
              stdio: "ignore",
              env: swapEnv,
            },
          );
          if (child.pid === undefined) {
            throw new TianshuUpdateError({
              phase: "swap",
              message: "无法启动 Windows 安装进程。",
            });
          }
          child.unref();
          return;
        }
        await NodeFSP.writeFile(prepared.scriptPath, buildDetachedSwapScript(), {
          encoding: "utf8",
          mode: 0o700,
        });
        await NodeFSP.chmod(prepared.scriptPath, 0o700);
        const child = NodeChildProcess.spawn(
          "/bin/sh",
          [
            prepared.scriptPath,
            String(process.pid),
            prepared.targetAppPath,
            prepared.stagedAppPath,
            prepared.backupAppPath,
            prepared.logFilePath,
          ],
          {
            detached: true,
            stdio: "ignore",
            env: buildSwapEnvironment(process.env),
          },
        );
        if (child.pid === undefined) {
          throw new TianshuUpdateError({
            phase: "swap",
            message: "无法启动更新替换进程。",
          });
        }
        child.unref();
      },
      catch: (cause) => toTianshuError("swap", "启动更新替换进程失败。", cause),
    });

    yield* options.destroyAllWindows;
    yield* options.exitApp(0);
  });

  const cleanupAfterStartup: TianshuMacUpdaterService["cleanupAfterStartup"] = ({
    appPath,
    baseDir,
    keepBackup,
  }) =>
    Effect.tryPromise({
      try: async () => {
        const updatesDir = NodePath.join(baseDir, "updates");
        const stagingRoot = NodePath.join(updatesDir, "staging");
        await NodeFSP.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);

        const entries = await NodeFSP.readdir(updatesDir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          if (entry.isDirectory() && entry.name.startsWith("extract-")) {
            await NodeFSP.rm(NodePath.join(updatesDir, entry.name), {
              recursive: true,
              force: true,
            }).catch(() => undefined);
          }
        }

        if (!keepBackup) {
          const bundlePath = resolveMacAppBundlePath(appPath);
          if (bundlePath) {
            const backupPath = NodePath.join(NodePath.dirname(bundlePath), BACKUP_APP_NAME);
            await NodeFSP.rm(backupPath, { recursive: true, force: true }).catch(() => undefined);
          }
        }
      },
      catch: (cause) => toTianshuError("preflight", "清理更新临时文件失败。", cause),
    }).pipe(Effect.ignore);

  return {
    readBuildMarker,
    check,
    download,
    prepareInstall,
    launchSwapAndExit,
    cleanupAfterStartup,
  };
}

export const layerLive = Layer.effect(
  TianshuMacUpdater,
  Effect.gen(function* () {
    const electronApp = yield* ElectronApp.ElectronApp;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    return makeTianshuMacUpdaterService({
      destroyAllWindows: electronWindow.destroyAll,
      exitApp: electronApp.exit,
    });
  }),
);

const noopReadBuildMarker = () => Effect.succeedNone;
const noopCheck = () =>
  Effect.fail(
    new TianshuUpdateError({
      phase: "check",
      message: "TianshuMacUpdater noop",
    }),
  );
const noopDownload = () =>
  Effect.fail(
    new TianshuUpdateError({
      phase: "download",
      message: "TianshuMacUpdater noop",
    }),
  );
const noopPrepareInstall = () =>
  Effect.fail(
    new TianshuUpdateError({
      phase: "preflight",
      message: "TianshuMacUpdater noop",
    }),
  );
const noopLaunchSwapAndExit = () =>
  Effect.fail(
    new TianshuUpdateError({
      phase: "swap",
      message: "TianshuMacUpdater noop",
    }),
  );
const noopCleanupAfterStartup = () => Effect.void;

export const layerNoop = (overrides: Partial<TianshuMacUpdaterService> = {}) =>
  Layer.succeed(TianshuMacUpdater, {
    readBuildMarker: noopReadBuildMarker,
    check: noopCheck,
    download: noopDownload,
    prepareInstall: noopPrepareInstall,
    launchSwapAndExit: noopLaunchSwapAndExit,
    cleanupAfterStartup: noopCleanupAfterStartup,
    ...overrides,
  });
