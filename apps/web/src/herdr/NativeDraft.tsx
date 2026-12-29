import type { HerdrAgent } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BlocksIcon, MessagesSquareIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { ClaudeAI, OpenAI } from "../components/Icons";
import { Button } from "../components/ui/button";
import { useHerdr } from "./HerdrProvider";
import { useChatProject } from "./NativeChatList";
import { agentName } from "./NativeSession";
import { useIssueText } from "./HerdrPage";
import { NativeMessageBox } from "./NativeMessageBox";

export function NativeDraft({ id, children }: { id: DraftId; children: ReactNode }) {
  const state = useHerdr();
  const gt = useGT();
  const { project } = useChatProject();
  const draft = useComposerDraftStore((store) => store.getDraftSession(id));
  const invested = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(id)),
  );
  const [classic, changeMode] = useState(() => state?.drafts.get("mode/" + id) === "classic");
  const [agent, choose] = useState<HerdrAgent>(() =>
    state?.drafts.get("mode/" + id) === "claude" ? "claude" : "codex",
  );
  const [text, setText] = useState(() => state?.drafts.get(id) ?? "");
  const issue = useIssueText(state?.issue ?? state?.actionIssue ?? null);
  const launch = state?.snapshot?.launch;
  if (
    !state?.chat ||
    !draft ||
    draft.environmentId !== state.environment.environmentId ||
    draft.promotedTo ||
    draft.envMode !== "local" ||
    draft.worktreePath ||
    draft.checkoutPullRequest ||
    draft.loadBalancedEnvironmentId ||
    invested
  )
    return children;
  const showTools = () => {
    state.drafts.set("mode/" + id, "classic");
    changeMode(true);
    if (text) {
      useComposerDraftStore.getState().setPrompt(id, text);
      state.drafts.delete(id);
      setText("");
    }
  };
  if (
    !launch?.chatProjectId ||
    project?.id !== draft.projectId ||
    !state.canControl ||
    !launch.agents.length
  ) {
    if (!text || classic) return children;
    return (
      <div className="flex flex-col gap-2 p-3 text-sm">
        <p role="alert" className="text-muted-foreground">
          {issue ?? gt("Native sessions are not enabled on this machine.")}
        </p>
        <pre className="max-h-32 overflow-auto font-sans whitespace-pre-wrap">{text}</pre>
        <div className="flex items-center gap-1">
          <Button size="compact" onClick={state.refresh}>
            {gt("Retry")}
          </Button>
          <Button size="compact" variant="outline" onClick={showTools}>
            {gt("More models & tools")}
          </Button>
        </div>
      </div>
    );
  }
  if (classic)
    return (
      <>
        <div className="flex justify-end px-2 pt-1">
          <Button
            size="sm"
            variant="ghost-muted"
            data-testid="native-choose"
            onClick={() => {
              state.drafts.delete("mode/" + id);
              changeMode(false);
            }}
          >
            <MessagesSquareIcon />
            {gt("Native chat")}
          </Button>
        </div>
        {children}
      </>
    );
  const selected = launch.agents.find((a) => a.agent === agent) ?? launch.agents[0]!;
  const update = (value: string) => {
    setText(value);
    if (value) state.drafts.set(id, value);
    else state.drafts.delete(id);
  };
  const attached = !!state.files.get(id)?.length;
  const submit = async () => {
    if ((!text.trim() && !attached) || state.pending) return;
    const started = await state.operate(
      { kind: "start", agent: selected.agent, parent: null },
      text.trim() || gt("Attachments"),
      id,
    );
    if (started) update("");
  };
  return (
    <div data-testid="native-draft">
      {issue ? (
        <div className="px-4 pt-2 text-xs text-destructive" role="alert">
          {issue}
        </div>
      ) : null}
      <NativeMessageBox
        filesKey={id}
        text={text}
        onChange={update}
        onSend={() => void submit()}
        action={gt("Send message to agent")}
        placeholder={gt("Message {agent}…", { agent: agentName(selected.agent) })}
        busy={!!state.pending}
        disabled={!text.trim() && !attached}
      >
        {launch.agents.map((a) => {
          const Icon = a.agent === "codex" ? OpenAI : ClaudeAI;
          return (
            <Button
              key={a.agent}
              type="button"
              size="sm"
              variant={selected.agent === a.agent ? "secondary" : "ghost-muted"}
              data-testid={"native-choose-" + a.agent}
              aria-pressed={selected.agent === a.agent}
              disabled={!!state.pending}
              onClick={() => {
                state.drafts.set("mode/" + id, a.agent);
                choose(a.agent);
              }}
              title={a.model ?? a.launcher}
            >
              <Icon className="size-4 shrink-0" />
              {agentName(a.agent)}
            </Button>
          );
        })}
        <Button
          size="sm"
          type="button"
          variant="ghost-muted"
          data-testid="native-more"
          title={attached ? gt("Remove attached files before switching inputs.") : undefined}
          disabled={!!state.pending || attached}
          onClick={showTools}
        >
          <BlocksIcon />
          {gt("More models & tools")}
        </Button>
      </NativeMessageBox>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-border/60 px-4 py-2 text-2xs text-muted-foreground">
        <span className="max-w-full truncate font-medium">
          {selected.launcher} · {selected.model ?? launch.workspace}
        </span>
        <span>
          {gt("Uses your local CLI account and its quota. Invite another agent from the session.")}
        </span>
      </div>
    </div>
  );
}
