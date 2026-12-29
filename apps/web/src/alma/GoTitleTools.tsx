import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PinIcon, PinOffIcon, SquareTerminalIcon } from "lucide-react";
import { useState } from "react";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../components/ui/menu";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../components/ui/tooltip";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useUiText } from "../i18n/useUiText";
import { observeResize } from "../lib/observeResize";
import {
  type ConversationToolsProps,
  ConversationToolButton,
  useConversationTools,
} from "./ConversationTools";
import { type GoIcon, goIcon, stripCapacity, stripWidth } from "./goDesign";

function Glyph({ name }: { name: GoIcon }) {
  return <span aria-hidden="true" data-go-glyph="" style={goIcon(name)} />;
}

export function GoTitleTools(props: ConversationToolsProps) {
  const gt = useGT();
  const text = useUiText();
  const navigate = useNavigate();
  const [pinned, setPinned] = useLocalStorage(
    "tianshu:alma-go-tools-pinned:v1",
    true,
    Schema.Boolean,
  );
  const [capacity, setCapacity] = useState(0);
  const [measure] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    return observeResize(node, ([entry]) => {
      if (entry) setCapacity(stripCapacity(entry.contentRect.width));
    });
  });
  const tools = useConversationTools(props).filter((tool) => !tool.disabled);
  const split = pinned ? capacity : 0;
  const folded = tools.slice(split);
  const label = text("More actions");
  return (
    <div
      ref={measure}
      data-go-strip=""
      data-testid="alma-tools"
      role="group"
      aria-label={gt("Conversation tools")}
      style={{ flexBasis: pinned ? stripWidth(tools.length) : 0 }}
    >
      {tools.slice(0, split).map((tool) => (
        <ConversationToolButton key={tool.id} controls={props} placement="title" tool={tool}>
          <Glyph name={tool.id} />
        </ConversationToolButton>
      ))}
      <Menu>
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger render={<button data-go-tool="more" type="button" aria-label={label} />}>
                <Glyph name="more" />
              </MenuTrigger>
            }
          />
          <TooltipPopup side="bottom">{label}</TooltipPopup>
        </Tooltip>
        <MenuPopup align="end" width="content">
          {folded.map((tool) => (
            <MenuItem key={tool.id} data-go-overflow={tool.id} onClick={tool.run}>
              <Glyph name={tool.id} />
              {tool.label}
            </MenuItem>
          ))}
          {folded.length ? <MenuSeparator /> : null}
          <MenuItem
            data-go-overflow="native-terminals"
            onClick={() => void navigate({ to: "/herdr" })}
          >
            <SquareTerminalIcon />
            {gt("Native terminals")}
          </MenuItem>
          <MenuItem data-go-pin="" onClick={() => setPinned(!pinned)}>
            {pinned ? <PinOffIcon /> : <PinIcon />}
            {pinned ? gt("Collapse tool rail") : gt("Expand tool rail")}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
