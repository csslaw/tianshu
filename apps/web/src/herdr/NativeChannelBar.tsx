import { useGT } from "gt-react";
import { BlocksIcon, TerminalIcon } from "lucide-react";
import { cn } from "../lib/utils";

export function NativeChannelBar({
  mode,
  onSelect,
  disabled,
}: {
  mode: "herdr" | "sdk";
  onSelect: (mode: "herdr" | "sdk") => void;
  disabled?: boolean;
}) {
  const gt = useGT();
  const isHerdr = mode === "herdr";
  return (
    <div
      data-testid="native-channel-bar"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5"
    >
      <div
        role="tablist"
        aria-label={gt("Connection channel")}
        className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={isHerdr}
          data-testid={isHerdr ? "native-mode-herdr" : "native-choose"}
          disabled={disabled}
          onClick={() => onSelect("herdr")}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50",
            isHerdr
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <TerminalIcon className="size-3.5 shrink-0" />
          {gt("Native chat (Herdr)")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isHerdr}
          data-testid={isHerdr ? "native-more" : "native-mode-sdk"}
          disabled={disabled}
          onClick={() => onSelect("sdk")}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50",
            !isHerdr
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <BlocksIcon className="size-3.5 shrink-0" />
          {gt("SDK access")}
        </button>
      </div>
      <span className="min-w-0 truncate text-2xs text-muted-foreground">
        {isHerdr
          ? gt("Local CLI via Herdr · uses your own account & quota")
          : gt("Workbench SDK & direct · remote accounts, worktrees & multi-model")}
      </span>
    </div>
  );
}
