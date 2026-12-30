import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";
import { AlmaSettings, AppSettings, WorldSettings, directNames } from "./settings.ts";

export const directClients = Object.entries(directNames).map(([name, label]) =>
  defineProviderClient({
    driverKind: ProviderDriverKind.make(name),
    label,
    hasDefaultInstance: false,
    settingsSchema:
      name === "fastctx" ? WorldSettings : name === "alma" ? AlmaSettings : AppSettings,
    badgeLabel:
      name === "fastctx"
        ? "F"
        : name === "dsh"
          ? "D"
          : name === "mcode"
            ? "M"
            : name === "agy" || name === "alma"
              ? "A"
              : name === "workbuddy"
                ? "W"
                : "Z",
  }),
);
