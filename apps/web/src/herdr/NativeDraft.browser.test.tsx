import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { NativeDraft } from "./NativeDraft";

const herdr = vi.hoisted(() => ({ state: undefined as unknown }));
vi.mock("./HerdrProvider", () => ({ useHerdr: () => herdr.state }));
vi.mock("./HerdrPage", () => ({ useIssueText: () => null }));
vi.mock("./NativeChatList", () => ({ useChatProject: () => ({ project: { id: "project" } }) }));

it("starts the agent with the model and effort shown on the buttons", async () => {
  const environmentId = EnvironmentId.make("local");
  const projectId = ProjectId.make("project");
  const draftId = DraftId.make("native-draft");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(environmentId, projectId), draftId);
  const operate = vi.fn(async () => true);
  const agent = (name: string, model: string) => ({
    agent: name,
    launcher: name,
    defaultModel: `${name}-default`,
    models: [`${name}-default`, model].map((id) => ({ id, efforts: ["low", "high"] })),
    defaultEffort: "low",
  });
  herdr.state = {
    chat: true,
    canControl: true,
    environment: { environmentId },
    snapshot: {
      launch: {
        chatProjectId: projectId,
        workspace: "studio",
        agents: [agent("claude", "opus"), agent("codex", "astra")],
      },
    },
    drafts: new Map(),
    files: new Map(),
    operate,
  };

  await using screen = await render(<NativeDraft id={draftId}>classic composer</NativeDraft>);
  const picker = screen.getByTestId("native-model-picker");
  await userEvent.click(picker);
  await userEvent.click(page.getByTestId("native-choose-codex"));
  await userEvent.click(page.getByTestId("native-model-astra"));
  await expect.element(picker).toHaveAccessibleName("Codex · astra");
  await userEvent.click(screen.getByTestId("native-effort-picker"));
  await userEvent.click(page.getByTestId("native-effort-high"));
  await expect.element(screen.getByTestId("native-effort-picker")).toHaveTextContent("High");

  await userEvent.type(screen.getByTestId("native-text"), "Tidy the notes{Enter}");
  expect(operate).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "start", agent: "codex", model: "astra", effort: "high" }),
    "Tidy the notes",
    draftId,
  );
});
