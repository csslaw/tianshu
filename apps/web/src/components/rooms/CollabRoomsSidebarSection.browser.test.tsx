import { CollabRoomError, type CollabRoom } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { testUiLocale } from "../../../test/uiLocale";
import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  rooms: [] as CollabRoom[],
  run: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("~/state/collabRooms", () => ({
  collabRooms: { update: { label: "update" }, remove: { label: "remove" } },
  useCollabRooms: () => mocks.rooms,
}));
vi.mock("~/state/entities", () => ({
  useProjects: () => [],
  useQuietThreadShells: () => [],
}));
vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: () => "env-1" }));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { label: string }) => (input: unknown) =>
    mocks.run(command.label, input),
}));
vi.mock("./NewCollabRoomDialog", () => ({ NewCollabRoomDialog: () => null }));
vi.mock(import("~/components/ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: mocks.toast } };
});

import { CollabRoomsSidebarSection } from "./CollabRoomsSidebarSection";

const FILE_REASON = "Rooms file unreadable: /data/collab-rooms.json";

const room: CollabRoom = {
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
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
};

function setup(outcome: "failure" | "success") {
  mocks.rooms = [room];
  mocks.run.mockReset();
  mocks.toast.mockReset();
  mocks.run.mockImplementation(async () =>
    outcome === "failure"
      ? { _tag: "Failure", cause: Cause.fail(new CollabRoomError({ message: FILE_REASON })) }
      : { _tag: "Success", value: {} },
  );
}

async function openRowMenu(screen: Awaited<ReturnType<typeof render>>) {
  await screen.getByRole("button", { name: "More actions" }).click({ force: true });
}

describe("collaboration rooms in the sidebar", () => {
  it("tells the user when archiving a room fails, and says why", async () => {
    using _locale = testUiLocale("en");
    setup("failure");
    await using screen = await render(<CollabRoomsSidebarSection />);
    await openRowMenu(screen);
    await page.getByRole("menuitem", { name: "Archive room" }).click();
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(mocks.run).toHaveBeenCalledWith("update", {
      environmentId: "env-1",
      input: { roomId: "room-1", archived: true },
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: FILE_REASON }),
    );
  });

  it("tells the user when pinning a room fails", async () => {
    using _locale = testUiLocale("en");
    setup("failure");
    await using screen = await render(<CollabRoomsSidebarSection />);
    await openRowMenu(screen);
    await page.getByRole("menuitem", { name: "Pin room" }).click();
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  });

  it("tells the user when removing a room fails, and the confirm dialog still closes", async () => {
    using _locale = testUiLocale("en");
    setup("failure");
    await using screen = await render(<CollabRoomsSidebarSection />);
    await openRowMenu(screen);
    await page.getByRole("menuitem", { name: "Remove this room" }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect.element(dialog).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Remove this room" }))
      .not.toBeInTheDocument();
    const confirm = dialog.getByRole("button", { name: "Remove", exact: true });
    await expect.element(confirm).toBeVisible();
    // The menu that opened the dialog leaves an inert overlay over it for a moment.
    confirm.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("stays quiet when the action works", async () => {
    using _locale = testUiLocale("en");
    setup("success");
    await using screen = await render(<CollabRoomsSidebarSection />);
    await openRowMenu(screen);
    await page.getByRole("menuitem", { name: "Archive room" }).click();
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});
