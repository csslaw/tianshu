import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { LabsSettingsPanel } from "./LabsSettingsPanel";

// The switch has no intrinsic size, so visibility needs the real stylesheet.
import "../../index.css";

it.each([
  // The Tianshu sidebar in use: the switch would trade its features for the unvetted one.
  { legacySidebarEnabled: true, boringSidebarEnabled: false, offered: false },
  // Already on the boring sidebar: the way back has to stay in reach.
  { legacySidebarEnabled: true, boringSidebarEnabled: true, offered: true },
  { legacySidebarEnabled: false, boringSidebarEnabled: false, offered: true },
])(
  "legacy sidebar $legacySidebarEnabled, boring sidebar $boringSidebarEnabled: switch offered $offered",
  async (scenario) => {
    const previousSettings = getClientSettings();
    using stack = new DisposableStack();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      legacySidebarEnabled: scenario.legacySidebarEnabled,
      boringSidebarEnabled: scenario.boringSidebarEnabled,
    });
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <LabsSettingsPanel />
      </SettingsScopeProvider>,
    );
    const toggle = screen.getByRole("switch", { name: "Boring sidebar (group by project)" });
    if (scenario.offered) {
      await expect.element(toggle).toBeVisible();
    } else {
      await expect.element(toggle).not.toBeInTheDocument();
    }
  },
);
