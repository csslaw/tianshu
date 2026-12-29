/**
 * ZCode's official model table (`zcode-builtin.json`). zcode-acp-server reads only the bundled copy,
 * so the bridge runs Tianshu's engine directory: the newest table, and the app's engine behind
 * zcodeEngineShim.ts. Model API requests are unchanged.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  makeZcodeTableRefresh,
  zcodeStateDirectory,
  zcodeTablesDirectory,
} from "@t3tools/provider-direct/zcodeTables";
export { zcodeStateDirectory, zcodeTablesDirectory };

import { ZCODE_ENGINE_SHIM_NAME, ZCODE_ENGINE_SHIM_SOURCE } from "./zcodeEngineShim.ts";

const ENGINE_ARG = /^ZCODE_BIN=(.+)$/;
import {
  parseZcodeBuiltinTable,
  parseBundleVersion,
  zcodePlanModels,
  zcodePlatformKey,
  type ZcodeBuiltinTable,
} from "@t3tools/provider-direct/zcodeModels";
export {
  parseZcodeBuiltinTable,
  parseBundleVersion,
  zcodePlanModels,
  zcodePlatformKey,
  type ZcodeBuiltinTable,
};
/** The engine a local ZCode agent runs: `env ZCODE_BIN=<engine> zcode-acp-server`, or the env's. */
export function zcodeEnginePath(
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
): string | undefined {
  for (const arg of args) {
    const match = ENGINE_ARG.exec(arg);
    if (match?.[1]) return match[1];
  }
  return environment.ZCODE_BIN?.trim() || undefined;
}

export function replaceZcodeEngine(
  args: ReadonlyArray<string>,
  engine: string,
  replacement: string,
): ReadonlyArray<string> {
  return args.map((arg) => (arg === `ZCODE_BIN=${engine}` ? `ZCODE_BIN=${replacement}` : arg));
}

export interface ZcodeEngineInstall {
  /** `<App>.app/Contents/Resources` */
  readonly resources: string;
  readonly version: string;
  readonly bundled: ZcodeBuiltinTable | undefined;
  readonly newest: ZcodeBuiltinTable | undefined;
}

const readTable = (fileSystem: FileSystem.FileSystem, file: string) =>
  fileSystem.readFileString(file).pipe(
    Effect.map((text): ZcodeBuiltinTable | undefined => {
      const parsed = parseZcodeBuiltinTable(text);
      return parsed ? { path: file, ...parsed } : undefined;
    }),
    Effect.orElseSucceed((): ZcodeBuiltinTable | undefined => undefined),
  );

const listDirectory = (fileSystem: FileSystem.FileSystem, directory: string) =>
  fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

/**
 * The app's bundled table and the newest one known: bundled, Tianshu's download, or a copy ZCode
 * synced for this app version. Reads only; a tie keeps the bundled copy.
 */
export const inspectZcodeEngine = Effect.fn("ZcodeBuiltin.inspect")(function* (input: {
  readonly engine: string;
  readonly zcodeHome: string;
  readonly directory: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (path.basename(input.engine) !== "zcode.cjs") return undefined;
  const glm = path.dirname(input.engine);
  if (path.basename(glm) !== "glm") return undefined;
  const resources = path.dirname(glm);
  const version = yield* fileSystem.readFileString(path.join(resources, "..", "Info.plist")).pipe(
    Effect.map(parseBundleVersion),
    Effect.orElseSucceed(() => undefined),
  );
  if (version === undefined) return undefined;
  const bundled = yield* readTable(
    fileSystem,
    path.join(resources, "config", "provider", "zcode-builtin.json"),
  );
  const candidates: Array<ZcodeBuiltinTable | undefined> = [
    bundled,
    yield* readTable(
      fileSystem,
      path.join(zcodeTablesDirectory(path, input.directory), `${version}.json`),
    ),
  ];
  const runtime = path.join(input.zcodeHome, "v2", "runtime", "provider");
  for (const platform of yield* listDirectory(fileSystem, runtime)) {
    const versionDir = path.join(runtime, platform, version);
    for (const endpoint of yield* listDirectory(fileSystem, versionDir)) {
      if (!endpoint.startsWith("endpoint-")) continue;
      candidates.push(
        yield* readTable(fileSystem, path.join(versionDir, endpoint, "zcode-builtin.json")),
      );
    }
  }
  let newest: ZcodeBuiltinTable | undefined;
  for (const table of candidates) {
    if (table && (newest === undefined || table.revision > newest.revision)) newest = table;
  }
  return { resources, version, bundled, newest } satisfies ZcodeEngineInstall;
});

export interface ZcodeEngineChoice {
  /** Tianshu's engine directory with the newest table, or the app's own engine if none can be made. */
  readonly engine: string;
  /** `provider\model` slugs of the plan models that engine's table offers. */
  readonly planModels: ReadonlyArray<string>;
}

export interface ZcodeBuiltinTables {
  readonly engineFor: (input: {
    readonly engine: string;
    readonly zcodeHome: string;
  }) => Effect.Effect<ZcodeEngineChoice>;
}

const zcodePlanModelSlugs = (table: Pick<ZcodeBuiltinTable, "accountModels">) =>
  [...zcodePlanModels(table)].flatMap(([providerId, models]) =>
    models.map((model) => `${providerId}\\${model}`),
  );

export const makeZcodeBuiltinTables = Effect.fn("ZcodeBuiltin.make")(function* (input: {
  readonly directory: string;
  readonly platformKey: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const refresh = yield* makeZcodeTableRefresh(input);
  const enginesDir = path.join(input.directory, "engines");

  /** Writes the shim unless the same script is already there; a running copy keeps its file. */
  const placeShim = Effect.fn("ZcodeBuiltin.placeShim")(function* (shim: string) {
    const current = yield* fileSystem.readFileString(shim).pipe(Effect.orElseSucceed(() => ""));
    if (current === ZCODE_ENGINE_SHIM_SOURCE) return;
    const temp = `${shim}.tmp-${yield* Clock.currentTimeMillis}`;
    yield* fileSystem.writeFileString(temp, ZCODE_ENGINE_SHIM_SOURCE);
    yield* fileSystem.rename(temp, shim);
  });

  /**
   * `<engines>/<version>-r<revision>-3/Resources`: the app's Resources linked, a real
   * `glm/provider`, and the shim the bridge launches.
   */
  const mirror = Effect.fn("ZcodeBuiltin.mirror")(function* (
    install: ZcodeEngineInstall,
    table: ZcodeBuiltinTable,
  ) {
    // `-2` added the app's Info.plist, where bridges from 0.91 read its version; `-3` the shim.
    const root = path.join(enginesDir, `${install.version}-r${table.revision}-3`);
    const shim = path.join(root, "Resources", "glm", ZCODE_ENGINE_SHIM_NAME);
    if (
      yield* fileSystem.exists(
        path.join(root, "Resources", "glm", "provider", "zcode-builtin.json"),
      )
    ) {
      yield* placeShim(shim);
      return shim;
    }
    const now = yield* Clock.currentTimeMillis;
    const staging = path.join(enginesDir, `.staging-${now}`);
    const resources = path.join(staging, "Resources");
    const glm = path.join(resources, "glm");
    yield* fileSystem.makeDirectory(path.join(glm, "provider"), { recursive: true });
    yield* fileSystem.symlink(
      path.join(install.resources, "..", "Info.plist"),
      path.join(staging, "Info.plist"),
    );
    for (const entry of yield* fileSystem.readDirectory(install.resources)) {
      if (entry === "glm") continue;
      yield* fileSystem.symlink(path.join(install.resources, entry), path.join(resources, entry));
    }
    for (const entry of yield* fileSystem.readDirectory(path.join(install.resources, "glm"))) {
      if (entry === "provider") continue;
      yield* fileSystem.symlink(path.join(install.resources, "glm", entry), path.join(glm, entry));
    }
    // A copy, not a link: the bridge re-reads the table before model requests and ZCode rewrites
    // its own copy in place.
    yield* fileSystem.copyFile(table.path, path.join(glm, "provider", "zcode-builtin.json"));
    yield* fileSystem.writeFileString(
      path.join(glm, ZCODE_ENGINE_SHIM_NAME),
      ZCODE_ENGINE_SHIM_SOURCE,
    );
    yield* fileSystem
      .rename(staging, root)
      .pipe(Effect.catch(() => fileSystem.remove(staging, { recursive: true })));
    yield* placeShim(shim);
    return shim;
  });

  const newestEngine = Effect.fn("ZcodeBuiltin.engineFor")(function* (request: {
    readonly engine: string;
    readonly zcodeHome: string;
  }) {
    const unchanged: ZcodeEngineChoice = { engine: request.engine, planModels: [] };
    const first = yield* inspectZcodeEngine({ ...request, directory: input.directory });
    if (first === undefined) return unchanged;
    yield* refresh(first.version).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not refresh ZCode's model table.", cause),
      ),
    );
    const install = yield* inspectZcodeEngine({ ...request, directory: input.directory });
    const newest = install?.newest;
    if (!install || !newest) return unchanged;
    return { engine: yield* mirror(install, newest), planModels: zcodePlanModelSlugs(newest) };
  });

  const engineFor: ZcodeBuiltinTables["engineFor"] = (request) =>
    newestEngine(request).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catchCause((cause) =>
        Effect.logWarning("Using ZCode's bundled model table.", cause).pipe(
          Effect.as<ZcodeEngineChoice>({ engine: request.engine, planModels: [] }),
        ),
      ),
    );

  return { engineFor } satisfies ZcodeBuiltinTables;
});
