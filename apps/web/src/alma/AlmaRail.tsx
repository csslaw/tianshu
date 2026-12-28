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
import { useState, type ReactElement } from "react";

import type { PanelLayoutControlsProps } from "../components/chat/PanelLayoutControls";
import { Button } from "../components/ui/button";
import { PopoverTrigger } from "../components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";

interface RailProps extends PanelLayoutControlsProps {
  reader: { open: boolean; toggle: () => void } | undefined;
  files: () => void;
  browser: (() => void) | undefined;
  plan: () => void;
  changes: (() => void) | undefined;
}

function Tool({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="left">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function AlmaRail(props: RailProps) {
  const gt = useGT();
  const [pinned, pin] = useState(true);
  const details = gt("Toggle thread details panel");
  const terminal = gt("Toggle terminal drawer");
  const panel = gt("Toggle right panel");
  const reader = props.reader?.open ? gt("Return to full timeline") : gt("Alma reader");
  const tools = [
    {
      label: gt("Files"),
      Icon: FilesIcon,
      action: props.files,
      disabled: !props.rightPanelAvailable,
    },
    { label: gt("Changes"), Icon: GitBranchIcon, action: props.changes },
    { label: gt("Plan"), Icon: ListChecksIcon, action: props.plan },
  ];
  const toggle = (
    <Button
      aria-label={details}
      aria-pressed={props.threadPanelOpen}
      variant={props.threadPanelOpen ? "secondary" : "ghost-muted"}
      size="icon-sm"
      data-thread-panel-toggle=""
      onClick={props.threadPanelPresentation === "popover" ? undefined : props.onToggleThreadPanel}
    >
      <SlidersHorizontalIcon className="size-3.5" />
    </Button>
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
          {props.reader ? (
            <Tool label={reader}>
              <Button
                size="icon-sm"
                variant={props.reader.open ? "secondary" : "ghost-muted"}
                aria-label={reader}
                aria-pressed={props.reader.open}
                data-testid="alma-reader-toggle"
                onClick={props.reader.toggle}
              >
                <BookOpenTextIcon className="size-3.5" />
              </Button>
            </Tool>
          ) : null}
          {tools.map(({ label, Icon, action, disabled }) =>
            action ? (
              <Tool key={label} label={label}>
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={label}
                  disabled={disabled}
                  onClick={action}
                >
                  <Icon className="size-3.5" />
                </Button>
              </Tool>
            ) : null,
          )}
          <Tool label={details}>
            {props.threadPanelPresentation === "popover" ? (
              <PopoverTrigger handle={props.threadPanelPopoverHandle} render={toggle} />
            ) : (
              toggle
            )}
          </Tool>
          <Tool label={terminal}>
            <Button
              variant={props.terminalOpen ? "secondary" : "ghost-muted"}
              size="icon-sm"
              aria-label={terminal}
              aria-pressed={props.terminalOpen}
              disabled={!props.terminalAvailable}
              onClick={props.onToggleTerminal}
            >
              <TerminalIcon className="size-3.5" />
            </Button>
          </Tool>
          {props.browser ? (
            <Tool label={gt("Browser")}>
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt("Browser")}
                onClick={props.browser}
              >
                <GlobeIcon className="size-3.5" />
              </Button>
            </Tool>
          ) : null}
          <Tool label={panel}>
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={panel}
              aria-pressed={props.rightPanelOpen}
              data-right-panel-toggle=""
              disabled={!props.rightPanelAvailable}
              onClick={props.onToggleRightPanel}
            >
              <PanelRightIcon className="size-3.5" />
            </Button>
          </Tool>
          <div className="my-0.5 h-px w-4 shrink-0 bg-border" />
        </>
      ) : null}
      <Tool label={pinLabel}>
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={pinLabel}
          aria-expanded={pinned}
          onClick={() => pin(!pinned)}
        >
          {pinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}
        </Button>
      </Tool>
    </aside>
  );
}
