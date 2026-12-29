import { useGT } from "gt-react";
import {
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  RadioIcon,
  RefreshCwIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { changedRows, scrollToShow } from "../alma/upstream/screenFollow";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { Button } from "../components/ui/button";
import { SidebarInset, useSidebar } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useHerdr } from "./HerdrProvider";
import { useStatusLabel } from "./HerdrSidebar";
import { NativeBar, NativeInput, NativeStart } from "./NativeSession";

export function TerminalOutput({
  text,
  complete,
  live,
}: {
  text: string;
  complete: boolean;
  live: boolean;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const viewport = useRef<HTMLPreElement>(null);
  const previous = useRef<string[] | null>(null);
  const [follow, setFollow] = useState(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- align a terminal redraw with the viewport until the user scrolls away.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const rows = text.split("\n");
    const range = previous.current ? changedRows(previous.current, rows) : null;
    previous.current = rows;
    if (!follow) return;
    if (!range || range[1] === rows.length - 1) {
      element.scrollTop = element.scrollHeight;
      return;
    }
    const height = parseFloat(getComputedStyle(element).lineHeight);
    const position = scrollToShow(
      range[0] * height,
      (range[1] + 1) * height,
      element.scrollTop,
      element.clientHeight,
      height,
    );
    if (position !== null) element.scrollTop = position;
  }, [text, follow]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <pre
        ref={viewport}
        tabIndex={0}
        aria-label={gt("Terminal output")}
        data-testid="herdr-output"
        onWheel={(event) => {
          if (event.deltaY < 0) setFollow(false);
        }}
        onKeyDown={(event) => {
          if (["PageUp", "ArrowUp", "Home"].includes(event.key)) setFollow(false);
        }}
        onTouchMove={() => setFollow(false)}
        className="min-h-0 flex-1 overflow-auto overscroll-contain font-mono text-ui-body leading-5.25 whitespace-pre text-foreground -outline-offset-2 selection:bg-primary/20"
      >
        {text || gt("No output.")}
      </pre>
      <div className="mt-2 flex min-h-9 shrink-0 items-center gap-1 border-t border-border/70 pt-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {live ? gt("Live screen") : complete ? gt("Read only") : gt("Read only · Recent output")}
        </span>
        <Button
          size="sm"
          variant={follow ? "secondary" : "ghost-muted"}
          aria-pressed={follow}
          onClick={() => setFollow(!follow)}
        >
          <ArrowDownToLineIcon />
          {gt("Follow output")}
        </Button>
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={!text}
          onClick={() => void copyToClipboard(text)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          {isCopied ? gt("Copied") : gt("Copy")}
        </Button>
      </div>
    </div>
  );
}

export function useIssueText(issue: NonNullable<ReturnType<typeof useHerdr>>["issue"]) {
  const gt = useGT();
  return issue
    ? {
        permission: gt("Terminal read access is required on this machine."),
        history: gt("The original session could not be verified. Your history was left unchanged."),
        attachment: gt("Could not attach the files. Check the upload and try again."),
        held: gt("The task was sent. Check the child session and return the result manually."),
        unsupported: gt("Native sessions are not enabled on this machine."),
        blocked: gt("Use the terminal keys to answer the prompt."),
        busy: gt("The terminal is busy. Check for active children or a draft."),
        uncertain: gt("Delivery is uncertain. Check the terminal before trying again."),
        disconnected: gt("Cannot reach this Tianshu server. Check its connection and version."),
        offline: gt("Native terminal service is offline. Click Retry or restart Tianshu."),
        incompatible: gt("This version of Herdr Core does not support the observation protocol."),
        timeout: gt("Herdr Core did not respond in time."),
        tooLarge: gt("The terminal list or output is too large. Try hiding finished terminals."),
        unavailable: gt("The terminal is unavailable. Select it again or refresh the list."),
      }[issue]
    : null;
}

function EmptyObservation() {
  const gt = useGT();
  const state = useHerdr();
  const { isMobile, setOpenMobile, setOpen } = useSidebar();
  const { issue, snapshot, target, selected } = state ?? {};
  const problem = useIssueText(issue ?? null);
  if (state?.canControl && !target) return <NativeStart />;
  const description =
    problem ??
    (!snapshot || selected
      ? gt("Loading…")
      : target
        ? gt("This terminal is no longer listed. Select another terminal.")
        : snapshot.terminals.length
          ? gt("Select a terminal to see its output.")
          : gt("No active terminals. Start a native session or show finished terminals."));
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <SquareTerminalIcon className="size-8 text-muted-foreground" strokeWidth={1.4} />
      <h2 className="text-base font-semibold">{gt("Native terminals")}</h2>
      <p role="status" className="max-w-sm text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      {state && problem && issue !== "permission" ? (
        <Button size="sm" variant="outline" onClick={state.refresh}>
          {gt("Retry")}
        </Button>
      ) : null}
      {snapshot && !selected ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => (isMobile ? setOpenMobile(true) : setOpen(true))}
        >
          {gt("Show terminals")}
        </Button>
      ) : null}
    </div>
  );
}

export function HerdrPage() {
  const state = useHerdr();
  const gt = useGT();
  const labels = useStatusLabel();
  const back = useNavigateToMainApp();
  const selected = state?.selected;
  const [drafts] = useState(() => new Map<string, string>());
  const actionProblem = useIssueText(state?.actionIssue ?? null);
  const live = Boolean(state?.canControl && selected?.native && selected.status !== "finished");
  const id = [
    state?.environment.environmentId,
    state?.snapshot?.coreId,
    selected?.address,
    selected?.createdAt,
  ].join(":");
  return (
    <SidebarInset className="h-dvh min-h-0 min-w-0 overflow-hidden" data-testid="herdr-page">
      <WorkspacePageHeader electron={isElectron} showQuota={false}>
        <div className="flex min-w-0 flex-1 items-center gap-1 [-webkit-app-region:no-drag]">
          <Button
            variant="ghost-muted"
            size="icon-sm"
            data-testid="herdr-back"
            aria-label={gt("Back")}
            onClick={() => void back()}
          >
            <ArrowLeftIcon />
          </Button>
          <span className="min-w-0 truncate text-ui-body text-muted-foreground">
            {selected?.workspace || state?.environment.label || gt("Native terminals")}
          </span>
          {selected ? (
            <>
              <span aria-hidden className="mx-1 text-muted-foreground/50">
                /
              </span>
              <h1 className="min-w-0 truncate text-ui-body font-medium">{selected.title}</h1>
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-2xs text-muted-foreground [-webkit-app-region:no-drag]">
          <span className="hidden sm:inline">{state?.snapshot?.version}</span>
          <span className="flex items-center gap-1">
            {live || (state?.canControl && !selected) ? (
              <>
                <RadioIcon className="size-3.5" />
                {gt("Native execution")}
              </>
            ) : (
              <>
                <EyeIcon className="size-3.5" />
                {gt("Read only")}
              </>
            )}
          </span>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("Refresh")}
            disabled={!state || state.issue === "permission"}
            onClick={state?.refresh}
          >
            <RefreshCwIcon />
          </Button>
        </div>
      </WorkspacePageHeader>
      <main className="mx-2 mb-3 flex min-h-0 flex-1 flex-col rounded-xl bg-card px-4 pt-4 pb-3 sm:mx-5 sm:mb-5">
        {actionProblem && (
          <div
            className="mb-2 shrink-0 rounded-lg bg-destructive/10 p-2 text-xs text-destructive"
            role="alert"
          >
            {actionProblem}
          </div>
        )}
        {selected && state?.output ? (
          <>
            <div className="mb-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <SquareTerminalIcon className="size-4" />
              <span className="truncate">{selected.program}</span>
              <code>{selected.address}</code>
              <span className="ml-auto">
                {labels[selected.status]} {selected.exitCode}
              </span>
            </div>
            {live && <NativeBar key={id} />}
            <TerminalOutput key={id} {...state.output} live={live} />
            {live && <NativeInput key={id} drafts={drafts} />}
          </>
        ) : (
          <EmptyObservation />
        )}
      </main>
    </SidebarInset>
  );
}
