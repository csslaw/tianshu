import { useGT } from "gt-react";
import { BlocksIcon, TerminalIcon, type LucideIcon } from "lucide-react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";

type NativeChannel = "herdr" | "sdk";

export function NativeChannelBar({
  mode,
  onSelect,
  disabled,
}: {
  mode: NativeChannel;
  onSelect: (mode: NativeChannel) => void;
  disabled?: boolean;
}) {
  const gt = useGT();
  const tab = (
    channel: NativeChannel,
    testId: string,
    Icon: LucideIcon,
    label: string,
    hint: string,
  ) => (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            role="tab"
            aria-selected={mode === channel}
            data-testid={testId}
            disabled={disabled}
            onClick={() => onSelect(channel)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50",
              mode === channel
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          />
        }
      >
        <Icon className="size-3.5 shrink-0" />
        {label}
      </TooltipTrigger>
      <TooltipPopup side="top">{hint}</TooltipPopup>
    </Tooltip>
  );
  return (
    <div
      data-testid="native-channel-bar"
      className="flex items-center border-b border-border/60 px-3 py-1.5"
    >
      <div
        role="tablist"
        aria-label={gt("Connection channel")}
        className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
      >
        {tab(
          "herdr",
          mode === "herdr" ? "native-mode-herdr" : "native-choose",
          TerminalIcon,
          gt("Native chat (Herdr)"),
          gt("Local CLI via Herdr · uses your own account & quota"),
        )}
        {tab(
          "sdk",
          mode === "herdr" ? "native-more" : "native-mode-sdk",
          BlocksIcon,
          gt("SDK access"),
          gt("Workbench SDK & direct · remote accounts, worktrees & multi-model"),
        )}
      </div>
    </div>
  );
}
