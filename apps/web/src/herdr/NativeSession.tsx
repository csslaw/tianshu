import type { HerdrAgent, HerdrSnapshot, HerdrTarget, HerdrTerminal } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  CornerUpLeftIcon,
  FolderIcon,
  GitBranchIcon,
  KeyboardIcon,
  MessageSquareIcon,
  PowerIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";
import { ClaudeAI, OpenAI } from "../components/Icons";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { useHerdr } from "./HerdrProvider";

type Launcher = NonNullable<HerdrSnapshot["launch"]>["agents"][number];

export function agentName(agent: HerdrAgent) {
  return agent === "claude" ? "Claude Code" : "Codex";
}

function name(entry: Launcher) {
  return entry.launcher === "claude-magpie"
    ? agentName(entry.agent) + " · Magpie"
    : agentName(entry.agent);
}

export function NativeStart() {
  const gt = useGT();
  const state = useHerdr();
  const launch = state?.snapshot?.launch;
  if (!state?.canControl || !launch) return null;
  return (
    <div
      className="scrollbar-gutter-both m-auto flex w-full max-w-2xl flex-col items-center gap-4 overflow-y-auto px-2 py-5"
      data-testid="native-home"
    >
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <FolderIcon className="size-3.5" /> {launch.workspace} · {gt("Herdr Core")}
      </div>
      <h2 className="text-xl font-semibold tracking-tight">{gt("Start a native session")}</h2>
      <div className="grid w-full gap-2 sm:grid-cols-2">
        {launch.agents.map((entry) => {
          const Icon = entry.agent === "claude" ? ClaudeAI : OpenAI;
          return (
            <button
              key={entry.agent}
              type="button"
              data-testid={"native-start-" + entry.agent}
              disabled={!!state.pending}
              className="flex cursor-pointer items-center gap-3 rounded-2xl border border-border/80 px-4 py-4 text-left shadow-xs transition-colors hover:bg-accent/70 disabled:cursor-wait disabled:opacity-60"
              onClick={() =>
                void state.operate({ kind: "start", agent: entry.agent, parent: null })
              }
            >
              <Icon className="size-6 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-sm font-medium">{name(entry)}</span>
                <span className="font-mono text-xs wrap-anywhere text-muted-foreground">
                  {entry.model ?? entry.launcher}
                </span>
              </span>
              <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground" />
            </button>
          );
        })}
      </div>
      <p className="max-w-md text-center text-xs leading-relaxed text-muted-foreground">
        {gt("Uses your local CLI account and its quota. Invite another agent from the session.")}
      </p>
    </div>
  );
}

function asTarget(coreId: string, row: HerdrTerminal): HerdrTarget {
  return { coreId, address: row.address, createdAt: row.createdAt };
}

export function NativeBar() {
  const gt = useGT();
  const state = useHerdr();
  const [ending, setEnding] = useState(false);
  const { snapshot, selected, target } = state ?? {};
  if (!state?.canControl || !snapshot?.launch || !selected?.native || !target) return null;
  const native = selected.native;
  const parent = snapshot.terminals.find((row) => row.address === native.parent);
  const peer = snapshot.launch.agents.find((entry) => entry.agent !== native.agent);
  const children = snapshot.terminals.filter(
    (row) => row.native?.parent === selected.address && row.status !== "finished",
  );
  return (
    <div className="mb-2 flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border/60 pb-2 text-xs">
      {parent && (
        <Button size="sm" variant="ghost-muted" onClick={() => state.select(parent)}>
          <CornerUpLeftIcon />
          {gt("Parent")} · {parent.address}
        </Button>
      )}
      {children.map((child) => (
        <Button
          size="sm"
          variant="secondary"
          key={child.address}
          onClick={() => state.select(child)}
        >
          <GitBranchIcon />
          {child.address}
        </Button>
      ))}
      {peer && !ending && (
        <Button
          size="sm"
          variant="outline"
          data-testid="native-invite"
          disabled={!!state.pending}
          onClick={() => void state.operate({ kind: "start", agent: peer.agent, parent: target })}
        >
          <GitBranchIcon />
          {gt("Invite {agent}", { agent: name(peer) })}
        </Button>
      )}
      <div className="ml-auto flex items-center gap-1">
        {ending ? (
          <>
            <Button size="sm" variant="ghost-muted" onClick={() => setEnding(false)}>
              {gt("Cancel")}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={!!state.pending}
              data-testid="native-confirm-end"
              onClick={() => void state.operate({ kind: "end", target })}
            >
              {gt("End this session")}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={!!state.pending && state.pending !== "delegate"}
              data-testid="native-interrupt"
              onClick={() => void state.operate({ kind: "interrupt", target })}
            >
              <SquareIcon />
              {gt("Interrupt turn")}
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={!!state.pending || children.length > 0}
              data-testid="native-end"
              title={children.length ? gt("End child sessions first.") : gt("End this session")}
              onClick={() => setEnding(true)}
            >
              <PowerIcon />
              {gt("End")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

const nativeKeys = [
  ["up", "↑"],
  ["down", "↓"],
  ["left", "←"],
  ["right", "→"],
  ["tab", "Tab"],
  ["esc", "Esc"],
  ["enter", "Enter"],
] as const;

type Route = "direct" | "delegate" | "report";

export function NativeInput({ drafts }: { drafts: Map<string, string> }) {
  const state = useHerdr();
  const gt = useGT();
  const { snapshot, selected, target } = state ?? {};
  const parent = snapshot?.terminals.find(
    (row) => row.address === selected?.native?.parent && row.native && row.status !== "finished",
  );
  const [route, changeRoute] = useState<Route>(parent ? "delegate" : "direct");
  const [keys, showKeys] = useState(false);
  const [autoReply, setAutoReply] = useState(false);
  const draftKey = (mode: Route) =>
    [
      state?.environment.environmentId,
      target?.coreId,
      target?.address,
      target?.createdAt,
      mode,
    ].join("/");
  const id = draftKey(route);
  const [text, setText] = useState(() => drafts.get(id) ?? "");
  if (!state || !selected?.native || !target || !snapshot) return null;
  const parentTarget = parent ? asTarget(snapshot.coreId, parent) : null;
  const from = route === "delegate" ? parentTarget : route === "report" ? target : null;
  const to = route === "report" ? parentTarget : target;
  const canRelay =
    route === "delegate" &&
    !!parentTarget &&
    !!snapshot.launch?.agents.some(
      (item) => item.agent === selected.native?.agent && item.canRelay,
    );
  const automatic = canRelay && autoReply;
  const recipient = (route === "report" ? parent : selected)?.status;
  const blocked = recipient === "blocked" || recipient === "unknown";
  const showPrompt = selected.status === "blocked" || selected.status === "unknown";
  const disabled =
    !!state.pending ||
    !to ||
    (route !== "direct" && !parentTarget) ||
    blocked ||
    recipient === "working" ||
    !text.trim();
  const update = (value: string) => {
    setText(value);
    if (value) drafts.set(id, value);
    else drafts.delete(id);
  };
  const send = async () => {
    if (!to || disabled) return;
    setAutoReply(false);
    const ok = await state.operate(
      automatic && from
        ? { kind: "delegate", target: to, from, text: text.trim() }
        : { kind: "send", target: to, from, text: text.trim() },
    );
    if (ok) update("");
  };
  const action =
    route === "report"
      ? gt("Report back")
      : route === "delegate"
        ? gt("Assign task")
        : gt("Send message to agent");
  return (
    <div className="flex shrink-0 flex-col gap-1.5 pt-1 text-xs" data-testid="native-compose">
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="sm"
          variant={route === "direct" ? "secondary" : "ghost-muted"}
          aria-pressed={route === "direct"}
          data-testid="native-direct"
          disabled={!!state.pending}
          onClick={() => {
            setAutoReply(false);
            changeRoute("direct");
            setText(drafts.get(draftKey("direct")) ?? "");
          }}
        >
          <MessageSquareIcon />
          {gt("Message {address}", { address: selected.address })}
        </Button>
        {parent &&
          (["delegate", "report"] as const).map((mode) => (
            <Button
              key={mode}
              size="sm"
              data-testid={"native-" + mode}
              variant={route === mode ? "secondary" : "ghost-muted"}
              aria-pressed={route === mode}
              disabled={!!state.pending}
              onClick={() => {
                setAutoReply(false);
                changeRoute(mode);
                setText(drafts.get(draftKey(mode)) ?? "");
              }}
            >
              {mode === "delegate" ? gt("Assign task") : gt("Report back")}
              <span className="font-mono text-2xs">
                {mode === "delegate"
                  ? parent.address + " → " + selected.address
                  : selected.address + " → " + parent.address}
              </span>
            </Button>
          ))}
        <div className="ml-auto">
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt("Terminal keys")}
            aria-expanded={keys || showPrompt}
            onClick={() => showKeys(!keys)}
          >
            <KeyboardIcon />
          </Button>
        </div>
      </div>
      {canRelay && (
        <label className="flex cursor-pointer items-center gap-1.5 px-1.5 py-1 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={autoReply}
            disabled={!!state.pending}
            data-testid="native-auto"
            onChange={(event) => setAutoReply(event.target.checked)}
          />
          {gt("Send this reply to the parent automatically. This starts another turn.")}
        </label>
      )}
      {state.pending === "delegate" && (
        <span role="status" className="text-xs text-muted-foreground">
          {gt("Waiting for the child session…")}
        </span>
      )}
      {keys || showPrompt ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="native-keys">
          <span className="mr-1 text-muted-foreground">
            {gt("Terminal keys")} · {target.address}
          </span>
          {nativeKeys.map(([key, symbol]) => (
            <Button
              key={key}
              data-testid={"native-key-" + key}
              size="sm"
              variant="outline"
              disabled={!!state.pending && state.pending !== "delegate"}
              onClick={() => void state.operate({ kind: "key", target, key })}
            >
              {symbol}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex items-end gap-2 rounded-2xl border border-border bg-background p-2 shadow-xs focus-within:border-foreground/25">
        <div className="min-w-0 flex-1">
          <Textarea
            unstyled
            rows={2}
            value={text}
            maxLength={16384}
            aria-label={action}
            data-testid="native-text"
            readOnly={!!state.pending}
            placeholder={
              blocked
                ? gt("Use the terminal keys to answer the prompt.")
                : route === "report"
                  ? gt("Review or paste the result before sending it to the parent.")
                  : gt("Write a message. ⌘/Ctrl + Enter sends.")
            }
            onChange={(event) => update(event.target.value)}
            onKeyDown={(event) => {
              if (
                !event.nativeEvent.isComposing &&
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey)
              ) {
                event.preventDefault();
                void send();
              }
            }}
          />
        </div>
        <Button
          size="sm-pill"
          aria-label={action}
          data-testid="native-send"
          disabled={disabled}
          onClick={() => void send()}
        >
          <ArrowUpIcon />
          {state.pending === "send" ? gt("Sending…") : action}
        </Button>
      </div>
    </div>
  );
}
