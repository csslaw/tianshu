import { agyClient } from "./server/agy/client.ts";
import { almaClient } from "./server/alma/client.ts";
import { AlmaHost } from "./server/alma/host.ts";
import { worldOptions } from "./server/world/access.ts";
import { dshClient } from "./server/dsh/client.ts";
import { DshHost } from "./server/dsh/host.ts";
import { dshLink } from "./server/dsh/link.ts";
import { mcodeClient } from "./server/mcode/client.ts";
import { workbuddyClient } from "./server/workbuddy/client.ts";
import { zcodeClient } from "./server/zcode/client.ts";
import { AlmaSettings, AppSettings, WorldSettings } from "./settings.ts";
import { directDriver } from "./server/driver.ts";
import { worldClient } from "./server/world/client.ts";
export type { DirectDriverEnv } from "./server/driver.ts";

export const DirectDrivers = [
  directDriver("dsh", AppSettings, (options) => {
    const host = new DshHost(options);
    return { connect: () => dshClient(options, dshLink(host)), dispose: () => host.dispose() };
  }),
  directDriver("zcode", AppSettings, (options) => ({ connect: () => zcodeClient(options) })),
  directDriver("mcode", AppSettings, (options) => ({ connect: () => mcodeClient(options) })),
  directDriver("agy", AppSettings, (options) => ({ connect: () => agyClient(options) })),
  directDriver("alma", AlmaSettings, (options) => {
    const host = new AlmaHost(options);
    return { connect: () => almaClient(options, host), dispose: () => host.dispose() };
  }),
  directDriver("workbuddy", AppSettings, (options) => ({
    connect: () => workbuddyClient(options),
  })),
  directDriver("fastctx", WorldSettings, ({ home, env, config }) => ({
    connect: () => worldClient(worldOptions(home, env, config)),
  })),
] as const;
