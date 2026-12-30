import {
  resolveProjectProviderInstanceEnabled,
  type HerdrAgent,
  type HerdrAgentModel,
  type HerdrEffort,
  type HerdrPermissionMode,
  type HerdrSnapshot,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  CpuIcon,
  GaugeIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { providersIgnoringCheckedAtAtom } from "../state/server";
import { prepareAttachmentFile } from "../components/chat/uploadAttachmentFile";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../components/ui/menu";
import { useHerdr } from "./HerdrProvider";
import { useChatProject } from "./NativeChatList";
import { HerdrAgentIcon, agentName, isHerdrAgent } from "./herdrAgentMeta";
import { useIssueText } from "./HerdrPage";
import { NativeMessageBox } from "./NativeMessageBox";
import { NativeChannelBar } from "./NativeChannelBar";

type LaunchAgent = NonNullable<HerdrSnapshot["launch"]>["agents"][number];

function effortLabel(level: HerdrEffort, gt: ReturnType<typeof useGT>) {
  switch (level) {
    case "off":
      return gt("Off");
    case "minimal":
      return gt("Minimal");
    case "low":
      return gt("Low");
    case "medium":
      return gt("Medium");
    case "high":
      return gt("High");
    case "xhigh":
      return gt("Extra High");
    case "max":
      return gt("Max");
  }
}

export function NativeDraft({ id, children }: { id: DraftId; children: ReactNode }) {
  const state = useHerdr();
  const draft = useComposerDraftStore((store) => store.getDraftSession(id));
  if (
    !state?.chat ||
    !draft ||
    draft.environmentId !== state.environment.environmentId ||
    draft.promotedTo ||
    draft.envMode !== "local" ||
    draft.worktreePath ||
    draft.checkoutPullRequest ||
    draft.loadBalancedEnvironmentId
  )
    return children;
  return (
    <NativeDraftActive id={id} state={state} draft={draft}>
      {children}
    </NativeDraftActive>
  );
}

function NativeDraftActive({
  id,
  state,
  draft,
  children,
}: {
  id: DraftId;
  state: NonNullable<ReturnType<typeof useHerdr>>;
  draft: NonNullable<
    ReturnType<ReturnType<typeof useComposerDraftStore.getState>["getDraftSession"]>
  >;
  children: ReactNode;
}) {
  const gt = useGT();
  const { project } = useChatProject();
  const [classic, changeMode] = useState(
    () =>
      state.drafts.get("mode/" + id) === "classic" ||
      (!state.drafts.has("mode/" + id) &&
        composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(id))),
  );
  const [agent, choose] = useState<HerdrAgent | null>(() => {
    const saved = state.drafts.get("mode/" + id);
    if (isHerdrAgent(saved)) return saved;
    const last = state.drafts.get("last-agent");
    return isHerdrAgent(last) ? last : null;
  });
  const [text, setText] = useState(() => state.drafts.get(id) ?? "");
  const [modelSearch, setModelSearch] = useState("");
  const [, bump] = useState(0);
  const issue = useIssueText(state.issue ?? state.actionIssue ?? null);
  const launch = state.snapshot?.launch;
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(draft.environmentId));
  const settings = useEnvironmentSettings(draft.environmentId);

  const switchToSdk = () => {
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
      store.setPrompt(id, text);
      state.drafts.delete(id);
      setText("");
    }
  };

  const switchToHerdr = () => {
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(id)?.prompt ?? "";
    state.drafts.delete("mode/" + id);
    changeMode(false);
    if (existing && !text) {
      setText(existing);
      state.drafts.set(id, existing);
      store.setPrompt(id, "");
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
          <Button size="compact" variant="outline" onClick={switchToSdk}>
            {gt("SDK access")}
          </Button>
        </div>
      </div>
    );
  }

  if (classic) {
    return (
      <div data-testid="sdk-draft-wrapper">
        <NativeChannelBar
          mode="sdk"
          disabled={!!state.pending}
          onSelect={(mode) => {
            if (mode === "herdr") switchToHerdr();
          }}
        />
        {children}
      </div>
    );
  }

  const selected: LaunchAgent =
    (agent && launch.agents.find((a) => a.agent === agent)) || launch.agents[0]!;
  const herdrAgents = new Set<HerdrAgent>(launch.agents.map((a) => a.agent));

  const modelKey = `model/${selected.agent}`;
  const effortKey = `effort/${selected.agent}`;
  const permKey = `perm/${selected.agent}`;

  const savedModel = state.drafts.get(modelKey);
  const chosenModel = savedModel && savedModel !== "__default__" ? savedModel : undefined;
  const availableModels: readonly HerdrAgentModel[] = selected.models ?? [];
  const activeModelObj = chosenModel
    ? availableModels.find((m) => m.id === chosenModel)
    : selected.defaultModel
      ? availableModels.find((m) => m.id === selected.defaultModel)
      : undefined;
  const displayModelLabel =
    activeModelObj?.label ??
    chosenModel ??
    selected.defaultModel ??
    selected.model ??
    gt("Default");

  const allowedEfforts: readonly HerdrEffort[] =
    activeModelObj?.efforts !== undefined ? activeModelObj.efforts : (selected.efforts ?? []);
  const savedEffort = state.drafts.get(effortKey) as HerdrEffort | undefined;
  const chosenEffort =
    savedEffort && allowedEfforts.includes(savedEffort) ? savedEffort : undefined;
  const displayEffort =
    chosenEffort ?? activeModelObj?.defaultEffort ?? selected.defaultEffort ?? undefined;

  const permissionMode: HerdrPermissionMode =
    selected.supportsPermissionMode !== false && state.drafts.get(permKey) === "bypass"
      ? "bypass"
      : "ask";

  const filteredModels = availableModels.filter((m) => {
    if (!modelSearch.trim()) return true;
    const q = modelSearch.trim().toLowerCase();
    return (
      m.id.toLowerCase().includes(q) ||
      (m.label?.toLowerCase().includes(q) ?? false) ||
      (m.group?.toLowerCase().includes(q) ?? false)
    );
  });
  const groupedModels = new Map<string, HerdrAgentModel[]>();
  for (const m of filteredModels) {
    const key = m.group ?? "";
    const list = groupedModels.get(key) ?? [];
    list.push(m);
    groupedModels.set(key, list);
  }

  const update = (value: string) => {
    setText(value);
    if (value) state.drafts.set(id, value);
    else state.drafts.delete(id);
  };
  const attached = !!state.files.get(id)?.length;
  const submit = async () => {
    if ((!text.trim() && !attached) || state.pending) return;
    const started = await state.operate(
      {
        kind: "start",
        agent: selected.agent,
        parent: null,
        ...(chosenModel ? { model: chosenModel } : {}),
        ...(chosenEffort ? { effort: chosenEffort } : {}),
        ...(selected.supportsPermissionMode !== false ? { permissionMode } : {}),
      },
      text.trim() || gt("Attachments"),
      id,
    );
    if (started) update("");
  };

  const hasNonHerdrProviders = (providers ?? []).some(
    (p) =>
      (["fastctx", "dsh", "zcode", "mcode"].includes(p.driver) ||
        (p.driver === "agy" && !herdrAgents.has("agy"))) &&
      p.enabled &&
      resolveProjectProviderInstanceEnabled(settings, draft.projectId, p.instanceId),
  );

  return (
    <div data-testid="native-draft">
      <NativeChannelBar
        mode="herdr"
        disabled={!!state.pending}
        onSelect={(mode) => {
          if (mode === "sdk") switchToSdk();
        }}
      />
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
        {...(selected.commands ? { commands: selected.commands } : {})}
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
              setModelSearch("");
              choose(a.agent);
            }}
            title={a.defaultModel ?? a.model ?? a.launcher}
          >
            <HerdrAgentIcon agent={a.agent} className="size-4 shrink-0" />
            {agentName(a.agent)}
          </Button>
        ))}

        {availableModels.length > 0 && (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="native-model-picker"
                  disabled={!!state.pending}
                  className="max-w-44"
                />
              }
            >
              <CpuIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{displayModelLabel}</span>
              <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="start" className="max-h-80 w-72 overflow-y-auto">
              {availableModels.length > 8 && (
                <div className="sticky top-0 z-10 bg-popover p-1.5">
                  <input
                    type="text"
                    value={modelSearch}
                    onChange={(event) => setModelSearch(event.target.value)}
                    onKeyDown={(event) => event.stopPropagation()}
                    placeholder={gt("Search models…")}
                    className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                  />
                </div>
              )}
              <MenuItem
                data-testid="native-model-default"
                onClick={() => {
                  state.drafts.set(modelKey, "__default__");
                  setModelSearch("");
                  bump((n) => n + 1);
                }}
              >
                <span className="flex-1 truncate">{gt("Default")}</span>
                {(selected.defaultModel ?? selected.model) && (
                  <span className="max-w-36 truncate text-2xs text-muted-foreground">
                    {selected.defaultModel ?? selected.model}
                  </span>
                )}
              </MenuItem>
              {[...groupedModels.entries()].map(([group, items]) =>
                group ? (
                  <MenuGroup key={group}>
                    <MenuGroupLabel>{group}</MenuGroupLabel>
                    {items.map((m) => (
                      <MenuItem
                        key={m.id}
                        data-testid={"native-model-" + m.id}
                        onClick={() => {
                          state.drafts.set(modelKey, m.id);
                          setModelSearch("");
                          bump((n) => n + 1);
                        }}
                      >
                        <span className="truncate">{m.label ?? m.id}</span>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                ) : (
                  items.map((m) => (
                    <MenuItem
                      key={m.id}
                      data-testid={"native-model-" + m.id}
                      onClick={() => {
                        state.drafts.set(modelKey, m.id);
                        setModelSearch("");
                        bump((n) => n + 1);
                      }}
                    >
                      <span className="truncate">{m.label ?? m.id}</span>
                    </MenuItem>
                  ))
                ),
              )}
            </MenuPopup>
          </Menu>
        )}

        {allowedEfforts.length > 0 && (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="native-effort-picker"
                  disabled={!!state.pending}
                />
              }
            >
              <GaugeIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span>{displayEffort ? effortLabel(displayEffort, gt) : gt("Default")}</span>
              <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuItem
                data-testid="native-effort-default"
                onClick={() => {
                  state.drafts.delete(effortKey);
                  bump((n) => n + 1);
                }}
              >
                {gt("Default")}
              </MenuItem>
              {allowedEfforts.map((level) => (
                <MenuItem
                  key={level}
                  data-testid={"native-effort-" + level}
                  onClick={() => {
                    state.drafts.set(effortKey, level);
                    bump((n) => n + 1);
                  }}
                >
                  {effortLabel(level, gt)}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}

        {selected.supportsPermissionMode !== false && (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant={permissionMode === "bypass" ? "warning-outline" : "ghost-muted"}
                  data-testid="native-permission-picker"
                  disabled={!!state.pending}
                />
              }
            >
              {permissionMode === "bypass" ? (
                <ShieldAlertIcon className="size-3.5 shrink-0" />
              ) : (
                <ShieldCheckIcon className="size-3.5 shrink-0" />
              )}
              <span>
                {permissionMode === "bypass" ? gt("Auto-approve") : gt("Ask before edits")}
              </span>
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuItem
                data-testid="native-permission-ask"
                onClick={() => {
                  state.drafts.set(permKey, "ask");
                  bump((n) => n + 1);
                }}
              >
                <ShieldCheckIcon className="size-3.5 shrink-0" />
                {gt("Ask before edits")}
              </MenuItem>
              <MenuItem
                data-testid="native-permission-bypass"
                onClick={() => {
                  state.drafts.set(permKey, "bypass");
                  bump((n) => n + 1);
                }}
              >
                <ShieldAlertIcon className="size-3.5 shrink-0 text-warning-foreground" />
                {gt("Auto-approve")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </NativeMessageBox>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-t border-border/60 px-4 py-1.5 text-2xs text-muted-foreground">
        <span className="max-w-full truncate">
          {selected.launcher} · {launch.workspace}
          {selected.commands?.length ? " · /" : ""}
        </span>
        {hasNonHerdrProviders && (
          <button
            type="button"
            className="cursor-pointer underline decoration-border underline-offset-2 hover:text-foreground"
            onClick={switchToSdk}
          >
            {gt("Need remote Claude / DSH / ZCode / MiniMax? Switch to SDK access")}
          </button>
        )}
      </div>
    </div>
  );
}
