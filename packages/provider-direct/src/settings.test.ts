import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, type ProviderInstanceConfig } from "@t3tools/contracts";
import { upgradeDirectInstance } from "./settings.ts";

function local(commandPath: string, ...commandArgs: string[]): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make("acpRegistry"),
    displayName: "Studio",
    accentColor: "#884400",
    environment: [{ name: "HEADER", value: "test", sensitive: true }],
    proxy: { url: "http://localhost:8080", noProxy: "local" },
    config: { enabled: false, source: "local", commandPath, commandArgs },
  };
}

describe("native provider migration", () => {
  it("keeps disabled instances, credentials and routing intact across old launcher formats", () => {
    for (const [instance, driver, config] of [
      [local("/usr/bin/python3", "/bin/fastctx-acp"), "fastctx", {}],
      [
        local(
          "/usr/bin/env",
          "ZCODE_BIN=/apps/ZCode Resources/glm/zcode.cjs",
          "/usr/local/bin/zcode-acp-server",
        ),
        "zcode",
        { binaryPath: "/apps/ZCode Resources/glm/zcode.cjs" },
      ],
      [
        local("env", "DSH_BIN=/apps/dsh", "python3", "/apps/dsh-acp.py"),
        "dsh",
        { binaryPath: "/apps/dsh" },
      ],
      [local("C:\\Tools\\zcode-acp-server.cmd"), "zcode", {}],
      [local("node", "/apps/dsh-acp.mjs"), "dsh", {}],
      [local("/apps/dsh", "acp"), "dsh", { binaryPath: "/apps/dsh" }],
      [local("dsh", "--profile=acp"), "dsh", { binaryPath: "dsh" }],
      [local("mcode", "acp"), "mcode", { binaryPath: "mcode" }],
      [local("/apps/agy-acp-skills"), "agy", {}],
      [
        local("C:\\Tools\\DSH.exe", "--profile", "acp"),
        "dsh",
        { binaryPath: "C:\\Tools\\DSH.exe" },
      ],
    ] as const) {
      const converted = upgradeDirectInstance(instance);
      expect(converted).toEqual({ ...instance, driver, enabled: false, config });
      expect(upgradeDirectInstance(converted)).toBe(converted);
    }
  });
  it("does not reinterpret third party launchers or silently discard command arguments", () => {
    for (const custom of [
      local("python3", "/custom/another-fastctx-acp"),
      local("zcode-acp-server", "--custom"),
      local("env", "CUSTOM_SCOPE=a", "dsh-acp"),
      local("mcode", "acp", "--custom"),
      local("dsh", "acp", "--custom"),
      local("dsh", "--profile", "personal"),
      local("node", "/apps/another-agent.mjs"),
      local("sh", "-c", "exec fastctx-acp"),
      { ...local("dsh-acp"), config: { source: "registry", commandPath: "dsh-acp" } },
    ])
      expect(upgradeDirectInstance(custom)).toBe(custom);
  });
});
