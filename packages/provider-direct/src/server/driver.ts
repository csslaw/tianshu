import {
  AcpRegistryOperationError,
  ProviderDriverKind,
  TextGenerationError,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  makeZcodeTableRefresh,
  zcodeStateDirectory,
  zcodeTablesDirectory,
} from "./zcode/tables.ts";
import { zcodePlatformKey } from "./zcode/models.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { FetchHttpClient } from "effect/http";
import { readZcodePlanUsage } from "./zcode/quota.ts";
import * as Stream from "effect/Stream";
import { directNames, type DirectName } from "../settings.ts";
import { makeDirectAdapter } from "./adapter.ts";
import type { DirectCatalog, DirectClient, DirectModel } from "./client.ts";
import { DirectError, isDirectError } from "./value.ts";

export type DirectDriverEnv =
  | Exclude<Effect.Services<ReturnType<typeof makeDirectAdapter>>, import("effect/Scope").Scope>
  | ProviderHost.ProviderHost
  | Path.Path;

function modelEntry(
  model: DirectModel,
  modes: DirectCatalog["modes"],
): ServerProvider["models"][number] {
  const options = (items: readonly string[]) => items.map((value) => ({ id: value, label: value }));
  return {
    slug: model.id,
    name: model.label,
    isCustom: false,
    ...(model.isDefault ? { isDefault: true } : {}),
    capabilities: createModelCapabilities({
      optionDescriptors: [
        ...(model.efforts?.length
          ? [
              {
                id: "effort",
                type: "select" as const,
                label: "Effort",
                role: "reasoning" as const,
                options: options(model.efforts),
                currentValue: model.defaultEffort ?? model.efforts[0]!,
              },
            ]
          : []),
        ...(modes?.length
          ? [
              {
                id: "mode",
                type: "select" as const,
                label: "Mode",
                options: modes.map((m) => ({ id: m.id, label: m.label })),
                currentValue: (modes.find((m) => m.isDefault) ?? modes[0]!).id,
              },
            ]
          : []),
      ],
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    }),
  };
}

const unsupported = (operation: string) =>
  Effect.fail(
    new TextGenerationError({
      operation,
      detail: "This client does not provide application text generation.",
    }),
  );
const textGeneration: ProviderInstance["textGeneration"] = {
  generateCommitMessage: () => unsupported("generateCommitMessage"),
  generatePrContent: () => unsupported("generatePrContent"),
  generateBranchName: () => unsupported("generateBranchName"),
  generateThreadTitle: () => unsupported("generateThreadTitle"),
  generateReviewGuide: () => unsupported("generateReviewGuide"),
  generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
};

const unavailable = (
  reason: "session_delete_unsupported" | "logout_unsupported" | "providers_unsupported",
) =>
  Effect.fail(
    new AcpRegistryOperationError({
      reason,
      message: "Use the native client to manage this account.",
    }),
  );

const readClient = <A>(
  connect: () => DirectClient,
  read: (client: DirectClient, signal: AbortSignal) => Promise<A>,
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const client = connect();
      try {
        return await read(client, signal);
      } finally {
        client.dispose?.();
      }
    },
    catch: (cause) =>
      isDirectError(cause) ? cause : new DirectError({ reason: "offline", cause }),
  });

function management(
  connect: () => DirectClient,
): NonNullable<ProviderInstance["nativeSessionManagement"]> {
  let aliases = new Map<string, readonly string[]>();
  return {
    previousSessionIds: (id) => aliases.get(id) ?? [],
    listSessions: Effect.fn("DirectProvider.listSessions")(function* ({ cwd, cursor }) {
      const start = cursor && /^\d{1,7}$/u.test(cursor) ? Number(cursor) : 0;
      const all = yield* readClient(connect, (c, s) => c.list(cwd, s)).pipe(
        Effect.mapError(
          (error) =>
            new AcpRegistryOperationError({ reason: "probe_failed", message: error.message }),
        ),
      );
      aliases = new Map(all.map((e) => [e.sessionId, e.previousIds ?? []]));
      const sessions = all.slice(start, start + 256).map((e) => ({
        sessionId: e.sessionId,
        cwd: e.cwd,
        additionalDirectories: [],
        title: e.title.slice(0, 1024) || null,
        updatedAt: e.updatedAt ?? null,
        importedThreadId: null,
        ...(e.model ? { model: e.model } : {}),
      }));
      return {
        sessions,
        nextCursor: start + sessions.length < all.length ? String(start + sessions.length) : null,
        canLoad: true,
        canResume: true,
        canDelete: false,
      };
    }),
    logout: () => unavailable("logout_unsupported"),
    deleteSession: () => unavailable("session_delete_unsupported"),
    listProviders: () => unavailable("providers_unsupported"),
    setProvider: () => unavailable("providers_unsupported"),
    disableProvider: () => unavailable("providers_unsupported"),
  };
}

export function directDriver<Config>(
  name: DirectName,
  configSchema: Schema.Codec<Config, unknown>,
  factory: (options: {
    home: string;
    tablesDir?: string;
    platform: NodeJS.Platform;
    arch: NodeJS.Architecture;
    env: NodeJS.ProcessEnv;
    config: Config;
  }) => {
    connect: () => DirectClient;
    dispose?: () => void;
  },
): ProviderDriver<Config, DirectDriverEnv> {
  const driverKind = ProviderDriverKind.make(name);
  const maintenance = Effect.succeed(
    makeManualOnlyProviderMaintenanceCapabilities({ provider: driverKind, packageName: null }),
  );
  return {
    driverKind,
    metadata: { displayName: directNames[name], hasDefaultInstance: false },
    configSchema,
    defaultConfig: () => Schema.decodeSync(configSchema)({}),
    create: Effect.fn("DirectProvider.create")(function* ({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }) {
      const home = yield* HostProcess.HomeDirectory;
      const env = yield* mergeProviderInstanceEnvironment(environment);
      const platform = yield* HostProcess.Platform;
      const arch = yield* HostProcess.Architecture;
      const host = yield* ProviderHost.ProviderHost;
      const filePath = yield* Path.Path;
      const directory = zcodeStateDirectory(filePath, host.paths.stateDir);
      const tableRefresh =
        name === "zcode" && enabled
          ? yield* makeZcodeTableRefresh({
              directory,
              platformKey: zcodePlatformKey(platform, arch),
            }).pipe(Effect.provide(FetchHttpClient.layer))
          : undefined;
      const { connect, dispose } = factory({
        home,
        platform,
        arch,
        ...(tableRefresh ? { tablesDir: zcodeTablesDirectory(filePath, directory) } : {}),
        env,
        config,
      });
      if (dispose) yield* Effect.addFinalizer(() => Effect.sync(dispose));
      const continuationIdentity = defaultProviderContinuationIdentity({ driverKind, instanceId });
      const orchestrationAdapter = yield* makeDirectAdapter(driverKind, instanceId, connect);
      const status = Effect.fn("DirectProvider.status")(function* (refresh: boolean) {
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        const catalog =
          enabled && refresh
            ? yield* readClient(connect, (c, s) => c.catalog(s)).pipe(
                Effect.catch((error) => Effect.succeed(error)),
              )
            : undefined;
        const fault = isDirectError(catalog) ? catalog : undefined;
        const ready = catalog && !isDirectError(catalog) ? catalog : undefined;
        const models = ready?.models.length
          ? ready.models
          : [{ id: "default", label: "Default", isDefault: true }];
        return {
          instanceId,
          driver: driverKind,
          ...(displayName ? { displayName } : {}),
          ...(accentColor ? { accentColor } : {}),
          continuation: { groupKey: continuationIdentity.continuationKey },
          supportsTextGeneration: false,
          enabled,
          installed: fault?.reason !== "offline",
          version: ready?.version ?? null,
          status: enabled ? (fault ? "error" : ready ? "ready" : "warning") : "disabled",
          auth: { status: ready ? "authenticated" : "unknown", canLogout: false },
          checkedAt,
          setup: { canInstall: false, canAuthenticate: false },
          ...(fault ? { message: fault.message } : {}),
          models: models.map((model) => modelEntry(model, ready?.modes)),
          supportedRuntimeModes:
            name === "mcode" || name === "agy"
              ? ["approval-required", "full-access"]
              : ["approval-required", "full-access"],
          nativeSessions: { canList: true, canLoad: true, canResume: true, canDelete: false },
          slashCommands: [],
          skills: ready?.skills ?? [],
        } satisfies ServerProvider;
      });
      const fs = yield* FileSystem.FileSystem;
      const path = filePath;
      const usage = (
        name === "zcode"
          ? readZcodePlanUsage(env.ZCODE_HOME).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
              Effect.provide(FetchHttpClient.layer),
              Effect.map((result) => result.usageLimits),
              Effect.orElseSucceed(() => undefined),
            )
          : readClient(connect, async (c, s) => c.usage?.(s)).pipe(
              Effect.orElseSucceed(() => undefined),
            )
      ).pipe(
        Effect.timeout("35 seconds"),
        Effect.orElseSucceed(() => undefined),
      );
      const snapshot = yield* makeManagedServerProvider({
        resolveMaintenance: () => maintenance,
        getSettings: Effect.succeed(enabled),
        streamSettings: Stream.empty,
        haveSettingsChanged: () => false,
        initialSnapshot: () => status(false),
        checkProvider: status(true),
        refreshOnInterval: enabled,
        checkUsageLimits: usage,
        enrichSnapshot: Effect.fn("DirectProvider.enrich")(function* ({
          snapshot,
          getSnapshot,
          publishSnapshot,
        }) {
          if (snapshot.status !== "ready") return;
          if (tableRefresh && snapshot.version) {
            const updated = yield* tableRefresh(snapshot.version).pipe(
              Effect.orElseSucceed(() => false),
            );
            if (updated) yield* publishSnapshot(yield* status(true));
          }
          const usageLimits = yield* usage;
          if (usageLimits) yield* publishSnapshot({ ...(yield* getSnapshot), usageLimits });
        }),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: driverKind,
              instanceId,
              detail: "Could not initialize the native client.",
              cause,
            }),
        ),
      );
      return {
        instanceId,
        driverKind,
        displayName,
        accentColor,
        enabled,
        continuationIdentity,
        snapshot,
        orchestrationAdapter,
        textGeneration,
        nativeSessionManagement: management(connect),
      };
    }),
  };
}
