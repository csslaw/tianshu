import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";

import { parseZcodeBuiltinTable } from "./models.ts";

const CLIENT_CONFIG_URL = "https://zcode.z.ai/api/v1/client/configs";
const TABLE_URL = /^https:\/\/[a-z0-9.-]+\.z\.ai\//i;
const MAX_TABLE_BYTES = 10_000_000;
const REQUEST_TIMEOUT = Duration.seconds(20);
/** ZCode asks for 120 s; Tianshu runs all day, so it checks less often. */
const MIN_REFRESH_MS = 10 * 60 * 1_000;
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Where Tianshu keeps fetched tables and engine directories, under the server's state dir. */
export const zcodeStateDirectory = (path: Path.Path, stateDir: string) =>
  path.join(stateDir, "zcode");

export const zcodeTablesDirectory = (path: Path.Path, directory: string) =>
  path.join(directory, "tables");

export const makeZcodeTableRefresh = Effect.fn("ZcodeTables.make")(function* (input: {
  readonly directory: string;
  readonly platformKey: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const tablesDir = zcodeTablesDirectory(path, input.directory);
  const nextCheck = yield* Ref.make<ReadonlyMap<string, number>>(new Map());

  const getJson = (url: string) =>
    httpClient.execute(HttpClientRequest.get(url)).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) =>
        collectUint8StreamText({ stream: response.stream, maxBytes: MAX_TABLE_BYTES }),
      ),
      Effect.timeout(REQUEST_TIMEOUT),
    );

  /** The engine's own client-config call (no credentials needed), then the table it names. */
  const refresh = Effect.fn("ZcodeBuiltin.refresh")(function* (version: string) {
    if (!/^[a-z0-9][\w.-]*$/iu.test(version)) return;
    const now = yield* Clock.currentTimeMillis;
    const due = (yield* Ref.get(nextCheck)).get(version) ?? 0;
    if (now < due) return;
    yield* Ref.update(nextCheck, (map) => new Map(map).set(version, now + MIN_REFRESH_MS));
    const configUrl = new URL(CLIENT_CONFIG_URL);
    configUrl.searchParams.set("app_version", version);
    configUrl.searchParams.set("platform", input.platformKey);
    const config = Option.getOrUndefined(decodeJson((yield* getJson(configUrl.toString())).text));
    const configs = isRecord(config) && isRecord(config.data) ? config.data.configs : undefined;
    const tableUrl = isRecord(configs) ? configs.builtin_provider_config_json : undefined;
    if (typeof tableUrl !== "string" || !TABLE_URL.test(tableUrl)) return;
    const metaPath = path.join(tablesDir, `${version}.url`);
    const known = yield* fileSystem.readFileString(metaPath).pipe(Effect.orElseSucceed(() => ""));
    const target = path.join(tablesDir, `${version}.json`);
    if (known.trim() === tableUrl && (yield* fileSystem.exists(target))) return;
    const text = (yield* getJson(tableUrl)).text;
    if (parseZcodeBuiltinTable(text) === undefined) return;
    yield* fileSystem.makeDirectory(tablesDir, { recursive: true });
    const temp = `${target}.tmp-${now}`;
    yield* fileSystem.writeFileString(temp, text);
    yield* fileSystem.rename(temp, target);
    yield* fileSystem.writeFileString(metaPath, tableUrl);
    return true;
  });

  return refresh;
});
