import {
  makeProviderSettingsSchema,
  TrimmedString,
  type ProviderInstanceConfig,
  ProviderDriverKind,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const optionalText = (title: string) =>
  TrimmedString.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    Schema.annotateKey({ title, providerSettingsForm: { clearWhenEmpty: "omit" } }),
  );
const enabled = Schema.Boolean.pipe(
  Schema.withDecodingDefault(Effect.succeed(true)),
  Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
);
export const WorldSettings = makeProviderSettingsSchema(
  {
    enabled,
    machine: optionalText("Remote machine"),
    account: optionalText("Account"),
    hub: optionalText("Hub"),
  },
  { order: ["machine", "account", "hub"] },
);
export const AppSettings = makeProviderSettingsSchema(
  { enabled, binaryPath: optionalText("Binary path") },
  { order: ["binaryPath"] },
);
export const directNames = { fastctx: "Fastctx", zcode: "ZCode", dsh: "DSH" } as const;
export type DirectName = keyof typeof directNames;
const base = (path: string) =>
  path
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.(?:exe|cmd)$/iu, "")
    .toLowerCase() ?? "";

export function upgradeDirectInstance(instance: ProviderInstanceConfig): ProviderInstanceConfig {
  if (instance.driver !== "acpRegistry") return instance;
  const config = instance.config;
  if (
    !config ||
    typeof config !== "object" ||
    !("source" in config) ||
    config.source !== "local" ||
    !("commandPath" in config) ||
    typeof config.commandPath !== "string"
  )
    return instance;
  const args = "commandArgs" in config ? config.commandArgs : [];
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === "string"))
    return instance;
  const argv: string[] = [config.commandPath, ...args];
  const env = new Map<string, string>();
  if (base(argv[0]!) === "env") {
    argv.shift();
    while (argv.length && /^[A-Z_]+=/u.test(argv[0]!)) {
      const raw = argv.shift()!;
      env.set(raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1));
    }
  }
  const launcher = base(argv[0] ?? "");
  if (
    /^python3?(?:\.\d+)?$/u.test(launcher) ||
    (launcher === "node" && base(argv[1] ?? "") === "dsh-acp.mjs")
  )
    argv.shift();
  const cli =
    launcher === "dsh" &&
    ((argv.length === 2 && (argv[1] === "acp" || argv[1] === "--profile=acp")) ||
      (argv.length === 3 && argv[1] === "--profile" && argv[2] === "acp"));
  if (!cli && argv.length !== 1) return instance;
  const file = base(argv[0]!);
  const name =
    file === "fastctx-acp" || file === "fastctx-acp.py"
      ? "fastctx"
      : file === "zcode-acp-server" || file === "zcode-acp"
        ? "zcode"
        : cli || file === "dsh-acp" || file === "dsh-acp.py" || file === "dsh-acp.mjs"
          ? "dsh"
          : undefined;
  if (!name) return instance;
  const known = new Set([
    "ZCODE_BIN",
    "DSH_BIN",
    "ZCODE_HOME",
    "ZCODE_DATA_BASE_DIR",
    "ZCODE_APP_VERSION",
    "DSH_HOME",
    "DSH_APP",
    "FASTCTX_HOME",
    "FASTCTX_WEB_CONF",
    "FASTCTX_SKILLS_DIR",
  ]);
  if ([...env.keys()].some((k) => !known.has(k))) return instance;
  const { nativeHost, ...rest } = instance;
  const binaryPath = cli ? argv[0] : env.get(name === "zcode" ? "ZCODE_BIN" : "DSH_BIN");
  const environment = [...(instance.environment ?? [])];
  for (const [key, value] of env) {
    if (key === "ZCODE_BIN" || key === "DSH_BIN" || environment.some((x) => x.name === key))
      continue;
    environment.push({ name: key, value, sensitive: false });
  }
  return {
    ...rest,
    driver: ProviderDriverKind.make(name),
    enabled: resolveProviderInstanceEnabled(instance),
    ...(nativeHost && name !== "fastctx" ? { nativeHost } : {}),
    ...(environment.length ? { environment } : {}),
    config: binaryPath && name !== "fastctx" ? { binaryPath } : {},
  };
}
