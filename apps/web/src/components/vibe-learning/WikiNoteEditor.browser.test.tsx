import type { CommitWikiMemoryInput, ReadWikiMemoryNoteResult } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { WikiNoteEditor } from "./WikiNoteEditor";

function sourceNote(): ReadWikiMemoryNoteResult {
  return {
    slug: "gateway",
    vault: "memory",
    path: "gateway.md",
    title: "Gateway",
    description: "",
    aliases: [],
    docType: "reference",
    tier: "active",
    status: "active",
    indexBucket: "hot",
    volatile: false,
    ttlDays: null,
    verifiedAt: null,
    supersededBy: null,
    hits30d: 0,
    sizeBytes: 48,
    contentHash: "version-1",
    updatedAt: "2026-01-01",
    currentExcerpt: "Port 80",
    entities: [],
    outgoing: [],
    backlinks: [],
    content: "## Current State\n- Port 80\n- Port 8080",
    writable: true,
    facts: [
      {
        id: "gateway-primary",
        line: 2,
        text: "Port 80",
        key: "primary",
        date: null,
        source: "manual",
      },
      {
        id: "gateway-other",
        line: 3,
        text: "Port 8080",
        key: "test",
        date: null,
        source: "manual",
      },
    ],
  };
}

it("requires a fresh preview and keeps the draft when another editor updates the selected fact", async () => {
  const note = sourceNote();
  const sent: CommitWikiMemoryInput[] = [];
  const onSubmit = async (input: CommitWikiMemoryInput) => {
    sent.push(input);
    return {
      ...input,
      vault: "memory",
      ok: !!input.preview,
      conflict: !input.preview,
      diff: "+ " + input.newClaims?.[0],
    };
  };
  await using screen = await render(
    <WikiNoteEditor note={note} canCommit onSubmit={onSubmit} onRefresh={() => {}} />,
  );
  await screen.getByRole("button", { name: "Correct a fact" }).click();
  const select = screen.getByRole("combobox");
  await select.selectOptions("gateway-other");
  const field = screen.getByPlaceholder("Replacement fact");
  await field.fill("Port 88");
  await screen.getByPlaceholder("Short changelog summary (log.md)").fill("Change alternate port");
  await screen.getByRole("button", { name: "Preview changes" }).click();
  await expect.element(screen.getByText("+ Port 88", { exact: true })).toBeVisible();
  await field.fill("Port 9090");
  await expect
    .element(screen.getByRole("button", { name: "Commit update" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Preview changes" }).click();
  await screen.getByRole("button", { name: "Commit update" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(field).toHaveValue("Port 9090");
  await expect.element(select).toHaveValue("");
  expect(sent.map((s) => s.preview)).toEqual([true, true, false]);
  expect(sent[2]).toMatchObject({
    replacedClaims: ["gateway-other"],
    expectedHash: "version-1",
    newClaims: ["Port 9090"],
  });
  await screen.rerender(
    <WikiNoteEditor
      note={{ ...note, contentHash: "version-2" }}
      canCommit
      onSubmit={onSubmit}
      onRefresh={() => {}}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Preview changes" })).toBeDisabled();
  await expect.element(field).toHaveValue("Port 9090");
});

it("pins the successor hash and reports a saved note separately from a snapshot failure", async () => {
  const note = sourceNote();
  const sent: CommitWikiMemoryInput[] = [];
  await using screen = await render(
    <WikiNoteEditor
      note={note}
      canCommit
      onRefresh={() => {}}
      onSubmit={async (input) => {
        sent.push(input);
        return {
          ...input,
          vault: "memory",
          ok: true,
          ...(input.preview
            ? {
                diff: "+ [[replacement]]",
                backlinksToReview: ["reference_note"],
                successorHash: "target-v1",
              }
            : { partial: true, warnings: ["SNAPSHOT_FAILED"] }),
        };
      }}
    />,
  );
  await screen.getByRole("button", { name: "Mark superseded" }).click();
  await screen
    .getByPlaceholder("Replacement note slug (e.g. new_service_guide)")
    .fill("replacement");
  await screen.getByPlaceholder("Short changelog summary (log.md)").fill("Switch gateway");
  await screen.getByRole("button", { name: "Preview changes" }).click();
  await expect.element(screen.getByText(/reference_note/)).toBeVisible();
  await screen.getByRole("button", { name: "Commit update" }).click();
  await expect.element(screen.getByText(/SNAPSHOT_FAILED/)).toBeVisible();
  expect(sent[1]?.successorHash).toBe("target-v1");
  await screen.rerender(
    <WikiNoteEditor
      note={{ ...note, vault: "learning" }}
      canCommit
      onRefresh={() => {}}
      onSubmit={async () => null}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Append facts" }))
    .not.toBeInTheDocument();
});
