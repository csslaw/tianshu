import { Navigate, useNavigate } from "@tanstack/react-router";
import {
  MessageId,
  type HerdrChatMessage,
  type HerdrConversation,
  type HerdrTerminal,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CheckIcon,
  CopyIcon,
  CornerDownRightIcon,
  FolderIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { AlmaReadingSurface } from "../alma/AlmaReader";
import { readerAssets } from "../alma/readerAssets";
import { CHAT_ROW_GUTTER } from "../alma/upstream/chatColumn";
import ChatMarkdown from "../components/ChatMarkdown";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { ComposerSurface } from "../components/chat/ComposerSurface";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useTheme } from "../hooks/useTheme";
import { cn } from "../lib/utils";
import type { TimelineEntry } from "../session-logic";
import { TerminalOutput, useIssueText } from "./HerdrPage";
import { UploadedMessageAttachments } from "../components/chat/UploadedMessageAttachments";
import { useHerdr } from "./HerdrProvider";
import { useStatusLabel } from "./HerdrSidebar";
import { NativeBar, NativeInput } from "./NativeSession";
import { HerdrAgentIcon, agentName } from "./herdrAgentMeta";
import { useChatProject } from "./NativeChatList";
import { appendOlder, sessionKey, trialChat } from "./nativeChat.logic";

type Connection = NonNullable<ReturnType<typeof useHerdr>>;
type Agent = NonNullable<HerdrTerminal["native"]>["agent"];

function textEntries(
  messages: readonly HerdrChatMessage[],
  rows: readonly HerdrTerminal[],
): TimelineEntry[] {
  return messages.flatMap(({ role, text, time, offset, from, attachments }): TimelineEntry[] => {
    if (role === "tool") return [];
    const id = String(offset);
    const sender = rows.find((row) => row.address === from)?.native;
    const createdAt = new Date(time).toISOString();
    const content = [text, ...(attachments?.map((a) => "📎 " + a.name) ?? [])].join("\n");
    return [
      {
        kind: "message",
        id,
        createdAt,
        message: {
          id: MessageId.make(id),
          role,
          text: from ? (sender ? agentName(sender.agent) : from) + " · " + content : content,
          runId: null,
          streaming: false,
          createdAt,
          updatedAt: createdAt,
        },
      },
    ];
  });
}

function ChatRow({
  message,
  agent,
  rows,
}: {
  message: HerdrChatMessage;
  agent: Agent;
  rows: readonly HerdrTerminal[];
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const gt = useGT();
  const connection = useHerdr();
  const { text, role, from } = message;
  const user = role === "user";
  const sender = rows.find((row) => row.address === from)?.native;
  if (role === "tool")
    return (
      <div
        className="flex items-center gap-2 py-1.5 text-xs text-muted-foreground"
        data-testid="chat-tool"
      >
        <WrenchIcon className="size-3.5" />
        {text}
      </div>
    );
  return (
    <article
      className={cn(
        "group/native-row relative flex min-w-0 flex-col gap-1 pt-2 pb-5",
        user ? "items-end" : "items-start",
      )}
      data-testid={"chat-" + role}
    >
      {user ? (
        <>
          {from ? (
            <div
              className="flex items-center gap-1 text-xs text-muted-foreground"
              data-testid="chat-sender"
            >
              <CornerDownRightIcon className="size-3" />{" "}
              <span aria-label={from}>{sender ? agentName(sender.agent) : from}</span>
            </div>
          ) : null}
          {!!message.attachments?.length && connection && (
            <div data-testid="native-sent-files" className="max-w-[88%]">
              <UploadedMessageAttachments
                environmentId={connection.environment.environmentId}
                attachments={message.attachments}
              />
            </div>
          )}
          <div
            dir="auto"
            className="max-w-[88%] px-3.5 py-2 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap"
            data-user-message-bubble=""
          >
            {text}
          </div>
        </>
      ) : (
        <>
          <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <HerdrAgentIcon agent={agent} className="size-3.5" />
            {agentName(agent)}
          </div>
          <div className="w-full min-w-0 text-sm leading-relaxed wrap-anywhere">
            <ChatMarkdown text={text} cwd={undefined} parseRawHtml={false} />
          </div>
        </>
      )}
      <div className="absolute bottom-0 flex h-5 items-center gap-1 text-2xs text-muted-foreground opacity-0 group-focus-within/native-row:opacity-100 group-hover/native-row:opacity-100 pointer-coarse:opacity-100">
        <time>
          {new Date(message.time).toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </time>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          onClick={() => void copyToClipboard(text)}
          aria-label={isCopied ? gt("Copied") : gt("Copy")}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </article>
  );
}

function Timeline({
  state,
  row,
  agent,
  reading,
  closeReader,
}: {
  state: Connection;
  row: HerdrTerminal;
  agent: Agent;
  reading: boolean;
  closeReader: () => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const [older, setOlder] = useState<HerdrConversation | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const anchored = useRef(true);
  const priorHeight = useRef<number | null>(null);
  const latest = state.conversation;
  const page = older && latest ? appendOlder(latest, older) : latest;
  const messages = page?.messages ?? [];
  const before = page?.before;
  const count = messages.length;
  const previous = async () => {
    if (!page || before == null || loading) return;
    setLoading(true);
    const previousPage = await state.earlier(before);
    setLoading(false);
    if (
      !previousPage ||
      previousPage.before === before ||
      previousPage.revision.split(":")[0] !== latest?.revision.split(":")[0]
    ) {
      setFailed(true);
      return;
    }
    setFailed(false);
    priorHeight.current = scroller.current?.scrollHeight ?? null;
    setOlder(appendOlder(page, previousPage));
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserve the current scroll anchor as the CLI appends messages or earlier pages enter the viewport.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || (!count && before === undefined && row.status !== "working")) return;
    if (priorHeight.current != null) {
      el.scrollTop += el.scrollHeight - priorHeight.current;
      priorHeight.current = null;
    } else if (anchored.current) el.scrollTop = el.scrollHeight;
  }, [count, before, row.status]);
  const active = row.status === "working";
  return (
    <div data-chat-canvas="" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <AlmaReadingSurface
        entries={reading ? textEntries(messages, state.snapshot?.terminals ?? []) : []}
        reader={
          reading && !active
            ? { bottom: 0, dark: resolvedTheme === "dark", onClose: closeReader }
            : undefined
        }
        threadKey={row.address}
      >
        <div
          ref={scroller}
          data-testid="native-timeline"
          role="log"
          aria-label={gt("Native chat")}
          onScroll={(event) => {
            const el = event.currentTarget;
            anchored.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
          }}
          className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto overscroll-contain"
        >
          <div
            className={cn(
              "mx-auto flex min-h-full max-w-(--chat-content-max-width) flex-col justify-start pt-4 pb-2 max-sm:px-4",
              CHAT_ROW_GUTTER,
            )}
          >
            {before != null ? (
              <div className="self-center">
                <Button
                  size="sm"
                  variant="ghost-muted"
                  data-testid="native-older"
                  disabled={loading}
                  onClick={() => void previous()}
                >
                  {failed ? gt("Retry") : gt("Load earlier messages")}
                </Button>
              </div>
            ) : null}
            {messages.map((m) => (
              <ChatRow
                message={m}
                agent={agent}
                key={m.offset}
                rows={state.snapshot?.terminals ?? []}
              />
            ))}
            {count === 0 && !active && (row.status === "blocked" || row.status === "unknown") ? (
              <div className="m-auto max-w-sm py-4 text-center text-sm text-muted-foreground">
                {gt("Use the terminal keys to answer the prompt.")}
              </div>
            ) : count === 0 && !active && !(row.status === "finished" && row.native?.origin) ? (
              <div className="m-auto max-w-sm py-4 text-center text-sm text-muted-foreground">
                {row.status === "finished" || row.status === "done"
                  ? gt("No verified messages yet. Check the live screen.")
                  : row.native?.parent
                    ? gt("Assign a task or message this agent directly.")
                    : gt("Message {agent}…", { agent: agentName(agent) })}
              </div>
            ) : null}
            {active ? (
              <div
                className="flex items-center gap-2 py-2 text-xs text-muted-foreground"
                role="status"
              >
                <span className="size-1.5 rounded-full bg-current" />
                {gt("Working")}
              </div>
            ) : null}
          </div>
        </div>
      </AlmaReadingSurface>
    </div>
  );
}

function Conversation({
  state,
  row,
  agent,
}: {
  state: Connection;
  row: HerdrTerminal;
  agent: Agent;
}) {
  const gt = useGT();
  const labels = useStatusLabel();
  const { project, create } = useChatProject();
  const [reading, setReading] = useState(false);
  const issue = useIssueText(state.actionIssue);
  const live = row.status !== "finished" && state.canControl;
  const archived = !!row.native?.origin && row.status === "finished";
  const launchEntry = state.snapshot?.launch?.agents.find((a) => a.agent === agent);
  const autoScreen = live && launchEntry?.hasTranscript === false;
  const count = row.native?.resumeCount ?? 0;
  const failure = archived ? state.snapshot?.nativeExit : undefined;
  const screenLabel = failure ? gt("Last screen") : gt("Live screen");
  const attention = row.status === "blocked" || row.status === "unknown" || row.status === "error";
  const key = state.target && sessionKey(state.target);
  const canRead =
    readerAssets &&
    !attention &&
    row.status !== "working" &&
    state.conversation?.messages?.some((m) => m.role !== "tool");
  return (
    <section data-chat-column="" data-go-column="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkspacePageHeader electron={isElectron} showQuota={false} data-chat-header="">
        <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
          <div className="hidden min-w-0 items-center gap-1.5 text-ui-body text-muted-foreground sm:flex">
            <FolderIcon className="size-3.5" />
            {project?.title ?? row.workspace}
            <span className="px-1">/</span>
          </div>
          <h1 className="min-w-0 truncate text-ui-body font-medium">
            {row.native?.caption || (key && state.titles.get(key)) || agentName(agent)}
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground [-webkit-app-region:no-drag]">
          <span className="hidden rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground/80 sm:inline">
            {["Herdr", row.native?.model, row.native?.effort].filter(Boolean).join(" · ")}
          </span>
          {row.native?.permissionMode === "bypass" ? (
            <span className="hidden rounded bg-warning-surface px-1.5 py-0.5 text-2xs font-medium text-warning-foreground sm:inline">
              {gt("Auto-approve")}
            </span>
          ) : null}
          <span data-testid="native-status" data-state={row.status}>
            {row.status === "unknown" && state.output?.text.trim()
              ? labels.blocked
              : count
                ? gt("History")
                : labels[row.status]}
          </span>
          {canRead ? (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              title={gt("Alma reader")}
              aria-label={gt("Alma reader")}
              data-testid="native-reader"
              aria-pressed={reading}
              onClick={() => setReading(!reading)}
            >
              <BookOpenIcon />
            </Button>
          ) : null}
          {(!archived || failure) && (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={screenLabel}
              title={screenLabel}
              data-testid="native-screen"
              aria-pressed={state.screen}
              onClick={() => state.showScreen(!state.screen)}
            >
              <SquareTerminalIcon />
            </Button>
          )}
          {project ? (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt("New chat")}
              title={gt("New chat")}
              onClick={() => void create()}
            >
              <SquarePenIcon />
            </Button>
          ) : null}
        </div>
      </WorkspacePageHeader>
      {live ? (
        <div className="mx-auto w-full max-w-(--chat-content-max-width) shrink-0 px-3 pt-1">
          <NativeBar />
        </div>
      ) : null}
      <Timeline
        state={state}
        row={row}
        agent={agent}
        reading={!!canRead && reading}
        closeReader={() => setReading(false)}
      />
      {(state.screen || attention || autoScreen) && state.output ? (
        <div
          data-testid="native-inline-terminal"
          className="mx-auto flex h-[min(33svh,22rem)] min-h-24 w-full max-w-(--chat-content-max-width) shrink flex-col rounded-xl border border-border bg-card p-3"
        >
          <TerminalOutput {...state.output} live={live} />
        </div>
      ) : null}
      {issue ? (
        <div
          role="alert"
          className="mx-auto w-full max-w-(--chat-content-max-width) px-4 py-1 text-xs text-destructive"
        >
          {issue}
        </div>
      ) : null}
      {archived && state.canControl && (
        <div
          data-testid="native-history"
          className="mx-auto flex w-full max-w-(--chat-content-max-width) shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border/60 px-5 py-4"
        >
          <div className="min-w-0 flex-1 basis-48 text-xs leading-relaxed text-muted-foreground">
            {failure && (
              <div role="status" data-testid="native-exit" className="mb-1 text-foreground">
                {gt("{agent} exited with code {code}. Check the last screen for details.", {
                  agent: agentName(failure.agent),
                  code: failure.code,
                })}
              </div>
            )}
            {count
              ? gt("Continue with the original context. Previous tasks will not be sent again.")
              : gt("No verified session is available to resume.")}
          </div>
          {count > 0 && state.target && (
            <Button
              data-testid="native-resume"
              size="sm"
              disabled={!!state.pending}
              onClick={() => {
                if (state.target) void state.operate({ kind: "resume", target: state.target });
              }}
            >
              <RotateCcwIcon />
              {state.pending === "resume"
                ? gt("Resuming…")
                : count > 1
                  ? gt("Resume {count} agents", { count })
                  : gt("Resume conversation")}
            </Button>
          )}
        </div>
      )}
      {live ? (
        <div data-chat-composer-overlay="" className="max-h-[43svh] shrink-0 overflow-y-auto pt-1">
          <div className="chat-composer-lane">
            <ComposerSurface.Shell>
              <ComposerSurface.Host>
                <NativeInput drafts={state.drafts} />
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function NativeConversation() {
  const gt = useGT();
  const state = useHerdr();
  const navigate = useNavigate();
  const issue = useIssueText(state?.issue ?? null);
  const row = state?.selected;
  if (!trialChat) return <Navigate to="/" replace />;
  return (
    <SidebarInset
      data-testid="native-conversation"
      data-chat-canvas=""
      className="h-svh min-h-0 min-w-0 overflow-hidden md:h-dvh"
    >
      {state?.chat && state.target && state.snapshot?.launch?.chatProjectId && row?.native ? (
        <Conversation
          key={sessionKey(state.target)}
          state={state}
          row={row}
          agent={row.native.agent}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4">
          <p role="status" className="text-center text-sm text-muted-foreground">
            {issue ??
              (state?.chat && state.observing
                ? gt("Loading…")
                : gt("This terminal is no longer listed. Select another terminal."))}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void navigate({ to: "/" })}>
              <ArrowLeftIcon />
              {gt("Back")}
            </Button>
            {state && (
              <Button variant="outline" onClick={state.refresh}>
                <RefreshCwIcon />
                {gt("Retry")}
              </Button>
            )}
          </div>
        </div>
      )}
    </SidebarInset>
  );
}
