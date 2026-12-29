import {
  EnvironmentId,
  ProviderDriverKind,
  type RemoteWorkbenchRequest,
  type RemoteWorkbenchState,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { RemoteWorkbench } from "./RemoteWorkbench";

it("clears the password after rejection and binds the chosen machine without replacing a different account", async () => {
  const empty: RemoteWorkbenchState = {
    status: "ready",
    accounts: [],
    address: "hub.example.test:7443",
    terminal: null,
  };
  const remoteWorkbench = vi.fn(
    async (input: RemoteWorkbenchRequest): Promise<RemoteWorkbenchState> => {
      if (input.action !== "login") return empty;
      if (input.password !== "test-only") return { ...empty, status: "refused" };
      return {
        ...empty,
        accounts: [{ hub: "studio", account: "second", online: true, machines: ["alpha", "beta"] }],
      };
    },
  );
  const persist = vi.fn(async () => true);
  const selected = vi.fn();
  using _bridge = stubGlobal("desktopBridge", { remoteWorkbench });
  await using screen = await render(
    <RemoteWorkbench
      environmentId={EnvironmentId.make("primary")}
      instances={{
        fastctx: { driver: ProviderDriverKind.make("fastctx"), config: {} },
        "fastctx-2": {
          driver: ProviderDriverKind.make("fastctx"),
          config: { hub: "studio", account: "first", machine: "beta" },
        },
      }}
      persist={persist}
      selected={selected}
      refresh={() => {}}
    />,
  );
  await screen.getByTestId("remote-workbench").click();
  await expect.element(page.getByLabelText("Hub address")).toHaveValue(empty.address);
  await userEvent.fill(page.getByLabelText("Account"), "second");
  const password = page.getByLabelText("Password");
  await userEvent.fill(password, "incorrect");
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await submit.click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(password).toHaveValue("");
  expect(persist).not.toHaveBeenCalled();
  await userEvent.fill(password, "test-only");
  await submit.click();
  await expect.element(page.getByRole("button", { name: "Connect to alpha" })).toBeVisible();
  expect(persist).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Connect to beta" }).click();
  await vi.waitFor(() => expect(selected).toHaveBeenCalledWith("fastctx-3"));
  expect(persist).toHaveBeenCalledExactlyOnceWith("fastctx-3", {
    driver: "fastctx",
    enabled: true,
    config: { hub: "studio", account: "second", machine: "beta" },
  });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
