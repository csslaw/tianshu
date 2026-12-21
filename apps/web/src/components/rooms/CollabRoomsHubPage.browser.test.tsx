import { CollabRoomError, type CollabRoom } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { testUiLocale } from "../../../test/uiLocale";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";

const mocks = vi.hoisted(() => ({
  rooms: [] as CollabRoom[],
  run: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("~/state/collabRooms", () => ({
  collabRooms: {
    update: { label: "update" },
    stop: { label: "stop" },
    remove: { label: "remove" },
  },
  useCollabRooms: () => mocks.rooms,
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useProjects: () => [],
  useQuietThreadShells: () => [],
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "env-1",
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { label: string }) => (input: unknown) =>
    mocks.run(command.label, input),
}));
vi.mock("./NewCollabRoomDialog", () => ({ NewCollabRoomDialog: () => null }));
vi.mock(import("~/components/ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: mocks.toast } };
});

import { CollabRoomsHubPage } from "./CollabRoomsHubPage";

const FILE_REASON = "Rooms file unreadable: /data/collab-rooms.json";

function makeRoom(patch: Partial<CollabRoom> = {}): CollabRoom {
  const now = "2026-12-19T00:00:00.000Z";
  return {
    id: "room-1",
    projectId: "proj-1" as never,
    title: "Design review",
    members: [],
    messages: [],
    status: "idle",
    active: null,
    queue: [],
    hops: 0,
    maxHops: 8,
    lastSpeaker: null,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

function setup(rooms: CollabRoom[]) {
  vi.setSystemTime(new Date("2026-12-20T00:00:00.000Z"));
  mocks.rooms = rooms;
  mocks.run.mockReset();
  mocks.toast.mockReset();
  mocks.run.mockImplementation(async () => ({
    _tag: "Failure",
    cause: Cause.fail(new CollabRoomError({ message: FILE_REASON })),
  }));
  return { [Symbol.dispose]: () => vi.useRealTimers() };
}

async function chooseFromMenu(name: string) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name }).click();
}

const hub = (
  <SidebarProvider>
    <CollabRoomsHubPage />
  </SidebarProvider>
);

describe("collaboration rooms hub", () => {
  it("tells the user when archiving a room fails, and says why", async () => {
    using _locale = testUiLocale("en");
    using _setup = setup([makeRoom()]);
    await using _screen = await render(hub);
    await chooseFromMenu("Archive room");
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: FILE_REASON }),
    );
  });

  it("tells the user when pinning a room fails", async () => {
    using _locale = testUiLocale("en");
    using _setup = setup([makeRoom()]);
    await using _screen = await render(hub);
    await chooseFromMenu("Pin room");
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  });

  it("tells the user when stopping a running room fails", async () => {
    using _locale = testUiLocale("en");
    using _setup = setup([makeRoom({ status: "running" })]);
    await using _screen = await render(hub);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(mocks.run).toHaveBeenCalledWith("stop", {
      environmentId: "env-1",
      input: { roomId: "room-1" },
    });
  });

  it("tells the user when renaming a room fails", async () => {
    using _locale = testUiLocale("en");
    using _setup = setup([makeRoom()]);
    await using _screen = await render(hub);
    await chooseFromMenu("Rename");
    const input = page.getByRole("textbox", { name: "Room title" });
    await input.fill("Renamed");
    await input.click();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  });

  it("tells the user when removing a room fails", async () => {
    using _locale = testUiLocale("en");
    using _setup = setup([makeRoom()]);
    await using _screen = await render(hub);
    await chooseFromMenu("Remove this room");
    const confirm = page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true });
    await expect.element(confirm).toBeVisible();
    // The menu that opened the dialog leaves an inert overlay over it for a moment.
    confirm.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  });

  it("tells the user once when archiving the idle rooms in bulk fails", async () => {
    using _locale = testUiLocale("en");
    const old = "2020-01-01T00:00:00.000Z";
    using _setup = setup([
      makeRoom({ id: "old-1", title: "Old one", updatedAt: old, createdAt: old }),
      makeRoom({ id: "old-2", title: "Old two", updatedAt: old, createdAt: old }),
    ]);
    await using _screen = await render(hub);
    await page.getByRole("button", { name: /Archive 2 idle/ }).click();
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  });
});
