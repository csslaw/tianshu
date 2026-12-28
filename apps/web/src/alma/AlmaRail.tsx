import { useGT } from "gt-react";
import {
  BookOpenTextIcon,
  FilesIcon,
  GitBranchIcon,
  GlobeIcon,
  ListChecksIcon,
  PanelRightIcon,
  PinIcon,
  PinOffIcon,
  SlidersHorizontalIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import {
  type ConversationToolsProps,
  ConversationToolButton,
  useConversationTools,
} from "./ConversationTools";

const icons = {
  reader: BookOpenTextIcon,
  files: FilesIcon,
  changes: GitBranchIcon,
  plan: ListChecksIcon,
  details: SlidersHorizontalIcon,
  terminal: TerminalIcon,
  browser: GlobeIcon,
  panel: PanelRightIcon,
};
const order = Object.keys(icons);

export function AlmaRail(props: ConversationToolsProps) {
  const gt = useGT();
  const [pinned, pin] = useState(true);
  const tools = useConversationTools(props).sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
  );
  const pinLabel = pinned ? gt("Collapse tool rail") : gt("Expand tool rail");
  return (
    <aside
      aria-label={gt("Conversation tools")}
      data-testid="alma-tools"
      data-alma-tools=""
      className={cn(
        "absolute z-30 flex flex-col items-center overflow-y-auto [scrollbar-width:none] border border-border bg-sidebar/95 [-webkit-app-region:no-drag]",
        !pinned && "border-transparent bg-transparent",
      )}
    >
      {pinned ? (
        <>
          {tools.map((tool) => {
            const Icon = icons[tool.id];
            return (
              <ConversationToolButton key={tool.id} controls={props} placement="rail" tool={tool}>
                <Icon className="size-3.5" />
              </ConversationToolButton>
            );
          })}
          <div className="my-0.5 h-px w-4 shrink-0 bg-border" />
        </>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={pinLabel}
              aria-expanded={pinned}
              onClick={() => pin(!pinned)}
            >
              {pinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}
            </Button>
          }
        />
        <TooltipPopup side="left">{pinLabel}</TooltipPopup>
      </Tooltip>
    </aside>
  );
}
