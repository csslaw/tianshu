import { useGT } from "gt-react";
import type { ReactElement } from "react";
import type { PanelLayoutControlsProps } from "../components/chat/PanelLayoutControls";
import { Button } from "../components/ui/button";
import { PopoverTrigger } from "../components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";

export interface ConversationToolsProps extends PanelLayoutControlsProps {
  reader: { open: boolean; toggle: () => void } | undefined;
  files: () => void;
  browser: (() => void) | undefined;
  plan: () => void;
  changes: (() => void) | undefined;
}

export interface ConversationTool {
  id: "files" | "changes" | "plan" | "details" | "terminal" | "browser" | "panel" | "reader";
  label: string;
  run: () => void;
  disabled?: boolean;
  pressed?: boolean;
  shortcut?: string | null;
}

export function useConversationTools(props: ConversationToolsProps) {
  const gt = useGT();
  const tools: ConversationTool[] = [
    { id: "files", label: gt("Files"), run: props.files, disabled: !props.rightPanelAvailable },
  ];
  if (props.changes) tools.push({ id: "changes", label: gt("Changes"), run: props.changes });
  tools.push(
    {
      id: "details",
      label: gt("Toggle thread details panel"),
      pressed: props.threadPanelOpen,
      shortcut: props.threadPanelShortcutLabel,
      run: props.onToggleThreadPanel,
    },
    {
      id: "terminal",
      label: gt("Toggle terminal drawer"),
      pressed: props.terminalOpen,
      shortcut: props.terminalShortcutLabel,
      run: props.onToggleTerminal,
      disabled: !props.terminalAvailable,
    },
  );
  if (props.browser) tools.push({ id: "browser", label: gt("Browser"), run: props.browser });
  tools.push(
    { id: "plan", label: gt("Plan"), run: props.plan },
    {
      id: "panel",
      label: gt("Toggle right panel"),
      pressed: props.rightPanelOpen,
      shortcut: props.rightPanelShortcutLabel,
      run: props.onToggleRightPanel,
      disabled: !props.rightPanelAvailable,
    },
  );
  if (props.reader)
    tools.push({
      id: "reader",
      label: props.reader.open ? gt("Return to full timeline") : gt("Alma reader"),
      pressed: props.reader.open,
      run: props.reader.toggle,
    });
  return tools;
}

export function ConversationToolButton({
  tool,
  controls,
  placement,
  children,
}: {
  tool: ConversationTool;
  controls: ConversationToolsProps;
  placement: "rail" | "title";
  children: ReactElement;
}) {
  const popover = tool.id === "details" && controls.threadPanelPresentation === "popover";
  const attrs = {
    "data-testid": tool.id === "reader" ? "alma-reader-toggle" : undefined,
    "data-thread-panel-toggle": tool.id === "details" ? "" : undefined,
    "data-right-panel-toggle": tool.id === "panel" ? "" : undefined,
    "aria-label": tool.label,
    "aria-pressed": tool.pressed,
    disabled: tool.disabled,
    onClick: popover ? undefined : tool.run,
  };
  const button =
    placement === "title" ? (
      <button type="button" data-go-tool={tool.id} {...attrs}>
        {children}
      </button>
    ) : (
      <Button size="icon-sm" variant={tool.pressed ? "secondary" : "ghost-muted"} {...attrs}>
        {children}
      </Button>
    );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          popover ? (
            <PopoverTrigger handle={controls.threadPanelPopoverHandle} render={button} />
          ) : (
            button
          )
        }
      />
      <TooltipPopup side={placement === "title" ? "bottom" : "left"}>
        {tool.label}
        {placement === "title" && tool.shortcut ? " (" + tool.shortcut + ")" : ""}
      </TooltipPopup>
    </Tooltip>
  );
}
