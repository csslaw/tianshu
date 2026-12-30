import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SidebarUpdateActionBanner, SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    confirm: vi.fn<(message: string) => Promise<boolean>>(async () => true),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../localApi", () => ({
  ensureLocalApi: () => ({
    dialogs: {
      confirm: mocks.confirm,
    },
  }),
}));
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
// The pill only renders in the desktop app.
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("./useUpdateEverything", () => ({
  useUpdateEverything: () => ({
    hasUpdates: mocks.hasUpdates,
    summary: "Update everything",
    version: null,
    providerCount: 0,
    rows: mocks.rows,
    restarts: [],
  }),
}));

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

const RELEASE_NOTES: DesktopUpdateState["releaseNotes"] = [
  { version: "0.0.50-nightly.2", items: ["Faster sidebar."], totalItems: 1 },
];

function setup(
  update: DesktopUpdateState | null,
  {
    hasUpdates = false,
    rows = [],
  }: { hasUpdates?: boolean; rows?: ReadonlyArray<UpdateEverythingRow> } = {},
) {
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
  mocks.confirm.mockReset();
  mocks.confirm.mockResolvedValue(true);
}

function publish(update: DesktopUpdateState | null) {
  return act(() => {
    mocks.update = update;
    mocks.notify();
  });
}

const releaseNotes = () => document.querySelector('[aria-label="Update release notes"]');

describe("SidebarUpdatePill release notes", () => {
  it("closes when the release notes stop applying", async () => {
    setup(nightlyUpdate(RELEASE_NOTES));
    await using _screen = await render(<SidebarUpdatePill />);
    await userEvent.tab();
    await vi.waitFor(() => expect(releaseNotes()).not.toBeNull());

    await publish(nightlyUpdate([]));
    await vi.waitFor(() => expect(releaseNotes()).toBeNull());
  });

  it("opens when release notes arrive while the trigger has keyboard focus", async () => {
    setup(nightlyUpdate([]));
    await using _screen = await render(<SidebarUpdatePill />);
    await userEvent.tab();
    expect(releaseNotes()).toBeNull();

    await publish(
      nightlyUpdate([
        {
          version: "0.0.50-nightly.2",
          items: ["**One-time tasks.** Pick a date."],
          totalItems: 1,
          stats: "3 changes from 2 contributors",
          footer: "Plus 2 more bug fixes.",
        },
      ]),
    );
    await expect.element(page.getByText("One-time tasks.", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Plus 2 more bug fixes.")).toBeVisible();
  });
});

describe("SidebarUpdatePill update everything", () => {
  it("does not refocus the update button after a pointer cancel", async () => {
    setup(null, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await userEvent.click(button);
    const cancel = page.getByRole("button", { name: "Cancel" });
    await expect.element(cancel).toBeVisible();

    await userEvent.click(cancel);
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(document.activeElement).not.toBe(button.element());
  });

  it("returns focus to the update button after Escape", async () => {
    setup(null, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await userEvent.click(button);
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.activeElement).toBe(button.element()));
  });

  it("exposes the machines as a table with each value in its column", async () => {
    const label = "DESKTOP-WORKSTATION-UPSTAIRS";
    setup(null, {
      hasUpdates: true,
      rows: [{ environmentId: null, label, app: "this-app", skipped: null, providers: ["Claude"] }],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    const table = page.getByRole("table");
    await expect.element(table.getByRole("columnheader", { name: "Machine" })).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "Tianshu" })).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "Providers" })).toBeVisible();
    const row = table.getByRole("row", { name: new RegExp(label) });
    await expect.element(row.getByRole("cell", { name: label, exact: true })).toBeVisible();
    await expect.element(row.getByRole("cell", { name: "Claude", exact: true })).toBeVisible();
  });
});

describe("SidebarUpdatePill one-click update", () => {
  function availableUpdate(version = "0.1.11+42"): DesktopUpdateState {
    return {
      ...nightlyUpdate([]),
      channel: "latest",
      currentVersion: "0.1.11+41",
      availableVersion: version,
      downloadedVersion: null,
    };
  }

  function installBridge(overrides: Partial<DesktopBridge>) {
    const previous = window.desktopBridge;
    const bridge = {
      downloadUpdate: vi.fn(),
      installUpdate: vi.fn(),
      checkForUpdate: vi.fn(),
      openExternal: vi.fn(async () => true),
      ...overrides,
    } as unknown as DesktopBridge;
    window.desktopBridge = bridge;
    return {
      bridge,
      [Symbol.dispose]: () => {
        if (previous === undefined) {
          delete window.desktopBridge;
        } else {
          window.desktopBridge = previous;
        }
      },
    };
  }

  it("confirms once, downloads, and automatically calls installUpdate", async () => {
    const update = availableUpdate("0.1.11+42");
    setup(update);
    const downloadedState: DesktopUpdateState = {
      ...update,
      status: "downloaded",
      downloadedVersion: "0.1.11+42",
      downloadPercent: 100,
    };
    const downloadUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: downloadedState,
    }));
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: downloadedState,
    }));
    using _bridge = installBridge({ downloadUpdate, installUpdate });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: /ready to download/i });
    await userEvent.click(button);

    await vi.waitFor(() => {
      expect(mocks.confirm).toHaveBeenCalledTimes(1);
      expect(downloadUpdate).toHaveBeenCalledTimes(1);
      expect(installUpdate).toHaveBeenCalledTimes(1);
      expect(installUpdate).toHaveBeenCalledWith("0.1.11+42");
    });
  });

  it("renders a full-width Update now banner without overflowing a narrow 200px footer", async () => {
    const update = availableUpdate("0.1.11+42");
    setup(update);
    const downloadedState: DesktopUpdateState = {
      ...update,
      status: "downloaded",
      downloadedVersion: "0.1.11+42",
      downloadPercent: 100,
    };
    const downloadUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: downloadedState,
    }));
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: downloadedState,
    }));
    using _bridge = installBridge({ downloadUpdate, installUpdate });
    await using screen = await render(
      <div data-testid="narrow-footer" style={{ width: "200px" }}>
        <SidebarUpdateActionBanner />
        <ul
          data-testid="narrow-utility-row"
          style={{ display: "flex", alignItems: "center", gap: "4px" }}
        >
          <li>
            <button type="button" style={{ width: "32px", height: "32px" }}>
              A
            </button>
          </li>
          <li>
            <button type="button" style={{ width: "32px", height: "32px" }}>
              B
            </button>
          </li>
          <li>
            <button type="button" style={{ width: "32px", height: "32px" }}>
              C
            </button>
          </li>
          <li>
            <button type="button" style={{ width: "32px", height: "32px" }}>
              D
            </button>
          </li>
          <SidebarUpdatePill />
        </ul>
      </div>,
    );

    const banner = screen.getByTestId("sidebar-update-action-banner");
    await expect.element(banner).toBeVisible();
    await expect.element(banner.getByText("Update now")).toBeVisible();
    await expect.element(banner.getByText("0.1.11+42")).toBeVisible();

    const row = screen.getByTestId("narrow-utility-row").element();
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);

    await userEvent.click(banner);
    await vi.waitFor(() => {
      expect(mocks.confirm).toHaveBeenCalledTimes(1);
      expect(downloadUpdate).toHaveBeenCalledTimes(1);
      expect(installUpdate).toHaveBeenCalledWith("0.1.11+42");
    });
  });

  it("calls neither downloadUpdate nor installUpdate when canceled", async () => {
    setup(availableUpdate("0.1.11+42"));
    mocks.confirm.mockResolvedValueOnce(false);
    const downloadUpdate = vi.fn();
    const installUpdate = vi.fn();
    using _bridge = installBridge({ downloadUpdate, installUpdate });
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(screen.getByRole("button", { name: /ready to download/i }));

    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(downloadUpdate).not.toHaveBeenCalled();
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("does not call installUpdate when download fails", async () => {
    const update = availableUpdate("0.1.11+42");
    setup(update);
    const downloadUpdate = vi.fn(async () => ({
      accepted: true,
      completed: false,
      state: {
        ...update,
        status: "error" as const,
        errorContext: "download" as const,
        message: "network error",
      },
    }));
    const installUpdate = vi.fn();
    using _bridge = installBridge({ downloadUpdate, installUpdate });
    await using screen = await render(<SidebarUpdatePill />);

    await userEvent.click(screen.getByRole("button", { name: /ready to download/i }));

    await vi.waitFor(() => expect(downloadUpdate).toHaveBeenCalledTimes(1));
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("shows compact progress text on the banner while downloading", async () => {
    setup({
      ...availableUpdate("0.1.11+42"),
      status: "downloading",
      downloadPercent: 42.8,
    });
    await using screen = await render(<SidebarUpdateActionBanner />);
    await expect
      .element(screen.getByTestId("sidebar-update-action-banner").getByText("Updating 42%"))
      .toBeVisible();
  });
});
