import type { HerdrAgent } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BlocksIcon, MessagesSquareIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { useAtomValue } from "@effect/atom-react";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ProjectId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { providersIgnoringCheckedAtAtom } from "../state/server";
import { prepareAttachmentFile } from "../components/chat/uploadAttachmentFile";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { Button } from "../components/ui/button";
import { useHerdr } from "./HerdrProvider";
import { useChatProject } from "./NativeChatList";
import { HerdrAgentIcon, agentName, isHerdrAgent } from "./herdrAgentMeta";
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
  const [agent, choose] = useState<HerdrAgent | null>(() => {
    const saved = state?.drafts.get("mode/" + id);
    if (isHerdrAgent(saved)) return saved;
    const last = state?.drafts.get("last-agent");
    return isHerdrAgent(last) ? last : null;
  });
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
    const store = useComposerDraftStore.getState();
    const attachments = state.files.get(id) ?? [];
    for (const item of attachments) {
      const checked = prepareAttachmentFile(item.file);
      if (!checked.ok) return;
      const { file, mimeType, kind } = checked.prepared;
      const asset = { id: item.id, name: file.name || kind, mimeType, sizeBytes: file.size, file };
      if (kind === "image")
        store.addImage(id, { ...asset, type: kind, previewUrl: URL.createObjectURL(file) });
      else store.addFiles(id, [{ ...asset, type: kind }]);
    }
    if (attachments.length) state.setFiles(id, []);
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
  const selected = (agent && launch.agents.find((a) => a.agent === agent)) || launch.agents[0]!;
  const herdrAgents = new Set<HerdrAgent>(launch.agents.map((a) => a.agent));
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
        {launch.agents.map((a) => (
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
              state.drafts.set("last-agent", a.agent);
              choose(a.agent);
            }}
            title={a.model ?? a.launcher}
          >
            <HerdrAgentIcon agent={a.agent} className="size-4 shrink-0" />
            {agentName(a.agent)}
          </Button>
        ))}
        <DirectChoices
          environmentId={draft.environmentId}
          projectId={draft.projectId}
          herdrAgents={herdrAgents}
          busy={!!state.pending}
          onSelect={(p) => {
            const model = p.models.find((m) => m.isDefault) ?? p.models[0];
            useComposerDraftStore
              .getState()
              .setModelSelection(
                id,
                { instanceId: p.instanceId, model: model?.slug ?? "default" },
                { replaceOptions: true },
              );
            showTools();
          }}
        />
        <Button
          size="sm"
          type="button"
          variant="ghost-muted"
          data-testid="native-more"
          disabled={!!state.pending}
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

function DirectChoices({
  environmentId,
  projectId,
  herdrAgents,
  busy,
  onSelect,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  herdrAgents: ReadonlySet<HerdrAgent>;
  busy: boolean;
  onSelect: (provider: ServerProvider) => void;
}) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const gt = useGT();
  const allowed = new Set<string>(["fastctx", "dsh", "zcode", "mcode"]);
  if (!herdrAgents.has("agy")) allowed.add("agy");
  return (providers ?? [])
    .filter(
      (p) =>
        allowed.has(p.driver) &&
        p.enabled &&
        resolveProjectProviderInstanceEnabled(settings, projectId, p.instanceId),
    )
    .map((p) => {
      const name =
        p.displayName ??
        (p.driver === "fastctx"
          ? gt("Remote Claude Code")
          : p.driver === "dsh"
            ? "DSH"
            : p.driver === "mcode"
              ? "MiniMax Code"
              : p.driver === "agy"
                ? "Antigravity"
                : "ZCode");
      return (
        <Button
          key={p.instanceId}
          variant="ghost-muted"
          type="button"
          size="sm"
          title={name}
          data-testid={"native-choose-" + p.driver}
          disabled={busy}
          onClick={() => onSelect(p)}
        >
          <ProviderInstanceIcon driverKind={p.driver} displayName={name} size="compact" />
          {name}
        </Button>
      );
    });
}
