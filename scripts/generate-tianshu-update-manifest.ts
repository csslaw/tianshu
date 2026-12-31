#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - Streaming SHA-256 uses Node's crypto and fs read stream APIs.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

export const TIANSHU_MANIFEST_SCHEMA_VERSION = 1;
export const TIANSHU_BUNDLE_ID = "io.github.doctorllll.tianshu";
export const DEFAULT_TIANSHU_RELEASE_REPO = "doctorllll/tianshu";
export const DEFAULT_MAX_RELEASE_NOTES = 15;
const MAX_RELEASE_NOTE_LENGTH = 200;

const FULL_GIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;
const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u;
const RELEASE_TAG_PATTERN = /^[A-Za-z0-9._-]+$/u;

const MERGE_COMMIT_PATTERN = /^merge\b/iu;
const UNIX_HOME_PATH_PATTERN = /\/(?:Users|home)\/[^/\s"'`)]+(?:\/[^\s"'`),;:]*)?/gu;
const WINDOWS_USER_PATH_PATTERN = /[A-Za-z]:\\Users\\[^\\\s"'`)]+(?:\\[^\s"'`),;:]*)?/gu;
const TILDE_PATH_PATTERN = /(^|[\s"'`(])~\/[^\s"'`),;:]+/gu;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;
const TOKEN_PATTERN =
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\bAKIA[0-9A-Z]{16}\b/gu;

export const TianshuReleasePlatformSchema = Schema.Literals(["darwin", "win32"]);
export type TianshuReleasePlatform = typeof TianshuReleasePlatformSchema.Type;
export const TianshuReleaseArchSchema = Schema.Literals(["arm64", "x64"]);
export type TianshuReleaseArch = typeof TianshuReleaseArchSchema.Type;

export const TianshuReleaseManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TIANSHU_MANIFEST_SCHEMA_VERSION),
  app: Schema.Literal("tianshu"),
  platform: TianshuReleasePlatformSchema,
  arch: TianshuReleaseArchSchema,
  version: Schema.String.check(Schema.isPattern(SEMVER_PATTERN)),
  commit: Schema.String.check(Schema.isPattern(FULL_GIT_SHA_PATTERN)),
  buildSeq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  publishedAt: Schema.String.check(Schema.isNonEmpty()),
  zipFileName: Schema.String.check(Schema.isNonEmpty()),
  zipUrl: Schema.String.check(Schema.isNonEmpty()),
  sha256: Schema.String.check(Schema.isPattern(SHA256_HEX_PATTERN)),
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  bundleId: Schema.Literal(TIANSHU_BUNDLE_ID),
  releaseNotes: Schema.Array(Schema.String),
  releaseUrl: Schema.String.check(Schema.isNonEmpty()),
});

export type TianshuReleaseManifest = typeof TianshuReleaseManifestSchema.Type;
const decodeTianshuReleaseManifest = Schema.decodeSync(TianshuReleaseManifestSchema);

export interface BuildTianshuReleaseManifestInput {
  readonly zipPath: string;
  readonly version: string;
  readonly commit: string;
  readonly buildSeq: number;
  readonly releaseTag: string;
  readonly platform?: TianshuReleasePlatform;
  readonly arch?: TianshuReleaseArch;
  readonly repo?: string;
  readonly notes?: ReadonlyArray<string>;
  readonly publishedAt?: string;
}

export class TianshuManifestError extends Schema.TaggedError<TianshuManifestError>()(
  "TianshuManifestError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

function redactSensitiveText(input: string): string {
  return input
    .replace(UNIX_HOME_PATH_PATTERN, "[path]")
    .replace(WINDOWS_USER_PATH_PATTERN, "[path]")
    .replace(TILDE_PATH_PATTERN, "$1[path]")
    .replace(TOKEN_PATTERN, "[redacted]")
    .replace(EMAIL_PATTERN, "[email]")
    .replace(/\s+/gu, " ")
    .trim();
}

export function sanitizeReleaseNotes(
  subjects: ReadonlyArray<string>,
  maxItems = DEFAULT_MAX_RELEASE_NOTES,
): string[] {
  const limit = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : DEFAULT_MAX_RELEASE_NOTES;
  const seen = new Set<string>();
  const sanitized: string[] = [];

  for (const rawSubject of subjects) {
    if (sanitized.length >= limit) break;
    const trimmed = rawSubject.trim();
    if (!trimmed) continue;
    if (MERGE_COMMIT_PATTERN.test(trimmed)) continue;

    const cleaned = redactSensitiveText(trimmed);
    if (!cleaned) continue;

    const bounded =
      cleaned.length > MAX_RELEASE_NOTE_LENGTH
        ? `${cleaned.slice(0, MAX_RELEASE_NOTE_LENGTH - 1).trimEnd()}…`
        : cleaned;
    if (seen.has(bounded)) continue;
    seen.add(bounded);
    sanitized.push(bounded);
  }

  return sanitized;
}

export async function computeFileSha256AndSize(
  filePath: string,
): Promise<{ readonly sha256: string; readonly size: number }> {
  const stats = await NodeFSP.stat(filePath);
  if (!stats.isFile()) {
    throw new Error(`Artifact path is not a regular file: ${filePath}`);
  }
  if (stats.size <= 0) {
    throw new Error(`Artifact file is empty: ${filePath}`);
  }

  return await new Promise<{ readonly sha256: string; readonly size: number }>(
    (resolve, reject) => {
      const hash = NodeCrypto.createHash("sha256");
      let bytesRead = 0;
      const stream = NodeFS.createReadStream(filePath);
      stream.on("data", (chunk) => {
        const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        bytesRead += buffer.byteLength;
        hash.update(buffer);
      });
      stream.on("error", reject);
      stream.on("end", () => {
        if (bytesRead !== stats.size) {
          reject(
            new Error(
              `Artifact size changed while hashing (expected ${stats.size} bytes, read ${bytesRead} bytes).`,
            ),
          );
          return;
        }
        resolve({
          sha256: hash.digest("hex"),
          size: bytesRead,
        });
      });
    },
  );
}

function validateRepo(rawRepo: string): string {
  const repo = rawRepo.trim();
  if (!REPO_PATTERN.test(repo)) {
    throw new Error(`Invalid repository format "${rawRepo}". Expected "owner/repo".`);
  }
  const owner = repo.split("/")[0]?.toLowerCase();
  if (owner === "pingdotgg") {
    throw new Error("Refusing to generate a manifest pointing at the upstream repository.");
  }
  return repo;
}

function validateReleaseTag(rawTag: string): string {
  const tag = rawTag.trim();
  if (!tag || !RELEASE_TAG_PATTERN.test(tag)) {
    throw new Error(`Invalid release tag "${rawTag}".`);
  }
  return tag;
}

function validatePublishedAt(rawPublishedAt: string | undefined): string {
  if (rawPublishedAt === undefined) {
    return DateTime.formatIso(DateTime.nowUnsafe());
  }
  const trimmed = rawPublishedAt.trim();
  const parsedMs = Date.parse(trimmed);
  if (!trimmed || Number.isNaN(parsedMs)) {
    throw new Error(`Invalid --published-at ISO timestamp: "${rawPublishedAt}".`);
  }
  return trimmed;
}

function validateArtifactFileName(artifactPath: string, platform: TianshuReleasePlatform): string {
  const fileName = NodePath.basename(artifactPath);
  const expectedExt = platform === "win32" ? ".exe" : ".zip";
  if (!fileName || fileName === "." || fileName === ".." || !fileName.endsWith(expectedExt)) {
    throw new Error(
      `Expected a ${expectedExt} artifact path for ${platform}, got "${artifactPath}".`,
    );
  }
  return fileName;
}

export async function buildTianshuReleaseManifest(
  input: BuildTianshuReleaseManifestInput,
): Promise<TianshuReleaseManifest> {
  const platform: TianshuReleasePlatform = input.platform ?? "darwin";
  const arch: TianshuReleaseArch = input.arch ?? (platform === "win32" ? "x64" : "arm64");
  const version = input.version.trim();
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error(`Invalid version "${input.version}".`);
  }

  const commit = input.commit.trim().toLowerCase();
  if (!FULL_GIT_SHA_PATTERN.test(commit)) {
    throw new Error(`Invalid git commit SHA "${input.commit}". Expected 40 lowercase hex chars.`);
  }

  if (!Number.isSafeInteger(input.buildSeq) || input.buildSeq < 1) {
    throw new Error(`Invalid buildSeq "${input.buildSeq}". Expected a positive integer.`);
  }

  const repo = validateRepo(input.repo ?? DEFAULT_TIANSHU_RELEASE_REPO);
  const releaseTag = validateReleaseTag(input.releaseTag);
  const publishedAt = validatePublishedAt(input.publishedAt);
  const zipFileName = validateArtifactFileName(input.zipPath, platform);
  const { sha256, size } = await computeFileSha256AndSize(input.zipPath);

  const encodedTag = encodeURIComponent(releaseTag);
  const encodedZip = encodeURIComponent(zipFileName);
  const releaseUrl = `https://github.com/${repo}/releases/tag/${encodedTag}`;
  const zipUrl = `https://github.com/${repo}/releases/download/${encodedTag}/${encodedZip}`;
  const releaseNotes = sanitizeReleaseNotes(input.notes ?? []);

  const manifest: TianshuReleaseManifest = {
    schemaVersion: TIANSHU_MANIFEST_SCHEMA_VERSION,
    app: "tianshu",
    platform,
    arch,
    version,
    commit,
    buildSeq: input.buildSeq,
    publishedAt,
    zipFileName,
    zipUrl,
    sha256,
    size,
    bundleId: TIANSHU_BUNDLE_ID,
    releaseNotes,
    releaseUrl,
  };

  return decodeTianshuReleaseManifest(manifest);
}

export function formatTianshuReleaseManifest(manifest: TianshuReleaseManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function splitNoteLines(content: string): string[] {
  return content.split(/\r?\n/u);
}

export const generateTianshuUpdateManifestCommand = Command.make(
  "generate-tianshu-update-manifest",
  {
    zip: Flag.String("zip").pipe(
      Flag.withDescription("Path to the platform artifact (.zip for macOS, .exe for Windows)."),
    ),
    out: Flag.String("out").pipe(
      Flag.withDescription("Output path for latest-mac-arm64.json or latest-win-x64.json."),
    ),
    platform: Flag.Literals("platform", ["darwin", "win32"] as const).pipe(
      Flag.withDescription("Target platform (darwin or win32)."),
      Flag.withDefault("darwin" as const),
    ),
    arch: Flag.Literals("arch", ["arm64", "x64"] as const).pipe(
      Flag.withDescription("Target CPU architecture (arm64 or x64)."),
      Flag.optional,
    ),
    version: Flag.String("version").pipe(Flag.withDescription("Semantic version string.")),
    commit: Flag.String("commit").pipe(Flag.withDescription("40-character git commit SHA.")),
    buildSeq: Flag.Int("build-seq").pipe(
      Flag.withSchema(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      Flag.withDescription("Positive integer build sequence number."),
    ),
    releaseTag: Flag.String("release-tag").pipe(
      Flag.withDescription("GitHub Release tag (e.g. build-42)."),
    ),
    repo: Flag.String("repo").pipe(
      Flag.withDescription("GitHub owner/repo slug."),
      Flag.withDefault(DEFAULT_TIANSHU_RELEASE_REPO),
    ),
    notesFile: Flag.String("notes-file").pipe(
      Flag.withDescription("Path to a newline-delimited file of commit subjects."),
      Flag.optional,
    ),
    notes: Flag.String("notes").pipe(
      Flag.withDescription("Inline newline-delimited commit subjects."),
      Flag.optional,
    ),
    publishedAt: Flag.String("published-at").pipe(
      Flag.withDescription("Explicit ISO-8601 publishedAt timestamp."),
      Flag.optional,
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const noteSubjects: string[] = [];
      if (Option.isSome(flags.notesFile)) {
        const content = yield* fs.readFileString(flags.notesFile.value);
        noteSubjects.push(...splitNoteLines(content));
      }
      if (Option.isSome(flags.notes)) {
        noteSubjects.push(...splitNoteLines(flags.notes.value));
      }

      const manifest = yield* Effect.tryPromise({
        try: () =>
          buildTianshuReleaseManifest({
            zipPath: path.resolve(flags.zip),
            platform: flags.platform,
            ...(Option.isSome(flags.arch) ? { arch: flags.arch.value } : {}),
            version: flags.version,
            commit: flags.commit,
            buildSeq: flags.buildSeq,
            releaseTag: flags.releaseTag,
            repo: flags.repo,
            notes: noteSubjects,
            ...(Option.isSome(flags.publishedAt) ? { publishedAt: flags.publishedAt.value } : {}),
          }),
        catch: (cause) =>
          new TianshuManifestError({
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });

      const outPath = path.resolve(flags.out);
      yield* fs.makeDirectory(path.dirname(outPath), { recursive: true });
      yield* fs.writeFileString(outPath, formatTianshuReleaseManifest(manifest));
    }),
).pipe(
  Command.withDescription(
    "Generate latest-mac-arm64.json for Tianshu direct GitHub Releases auto-update.",
  ),
);

if (import.meta.main) {
  Command.run(generateTianshuUpdateManifestCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
