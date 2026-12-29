import { useGT } from "gt-react";
import * as Hash from "effect/Hash";
import { useState } from "react";
import {
  CornerDownRightIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  SquarePenIcon,
} from "lucide-react";
import { ClaudeAI, OpenAI } from "../components/Icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { useSidebar } from "../components/ui/sidebar";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects } from "../state/entities";
import { cn } from "../lib/utils";
import { useHerdr } from "./HerdrProvider";
import { useStatusLabel } from "./HerdrSidebar";
import { agentName } from "./NativeSession";
import { asTarget, groupChats, sessionKey } from "./nativeChat.logic";

export function useChatProject() {
  const state = useHerdr();
  const projects = useProjects();
  const start = useNewThreadHandler();
  const project = projects.find(
    (item) =>
      item.environmentId === state?.environment.environmentId &&
      item.id === state?.snapshot?.launch?.chatProjectId &&
      Hash.string(item.workspaceRoot) === state.snapshot?.launch?.chatRootHash,
  );
  const create = (destination = project) =>
    destination &&
    start(
      { environmentId: destination.environmentId, projectId: destination.id },
      { forceNew: true, envMode: "local" },
    );
  return { project, create, projects };
}

export function NativeChatList() {
  const state = useHerdr();
  const { project, create, projects } = useChatProject();
  const gt = useGT();
  const labels = useStatusLabel();
  const { isMobile, setOpenMobile } = useSidebar();
  const [expanded, setExpanded] = useState(true);
  const snapshot = state?.snapshot;
  if (!state?.chat || !snapshot?.launch?.chatProjectId || !project || !state.canControl)
    return null;
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  const rows = groupChats(snapshot.terminals);
  const choices = snapshot.launch.projectBinding
    ? projects.filter(
        (item) => item.environmentId === project.environmentId && item.archivedAt == null,
      )
    : [];
  return (
    <section
      data-testid="native-chat-list"
      aria-label={gt("Native chat")}
      className="mx-2 flex min-w-0 shrink-0 flex-col"
    >
      <div className="flex items-center gap-1 px-1.5">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          data-testid="native-new-chat"
          onClick={() => {
            close();
            void create();
          }}
        >
          <SquarePenIcon className="size-3.5" />
          {gt("New chat")}
          <span className="truncate text-2xs font-normal">{project.title}</span>
        </button>
        {choices.length > 1 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Choose a project")}
                  title={gt("Choose a project")}
                  data-testid="native-project-picker"
                />
              }
            >
              <ChevronDownIcon />
            </MenuTrigger>
            <MenuPopup align="start">
              {choices.map((item) => (
                <MenuItem
                  key={item.id}
                  data-testid={"native-project-" + item.id}
                  onClick={() => {
                    close();
                    void create(item);
                  }}
                  title={item.workspaceRoot}
                >
                  <span className="max-w-64 truncate">{item.title}</span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
        {rows.length > 0 ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Native chat")}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRightIcon className={expanded ? "rotate-90" : ""} />
          </Button>
        ) : null}
      </div>
      {expanded && (
        <div className="max-h-[24svh] min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain">
          {rows.map((row) => {
            if (!row.native) return null;
            const key = sessionKey(asTarget(snapshot.coreId, row));
            const active = state.selected?.address === row.address;
            const label = agentName(row.native.agent);
            const status =
              active && row.status === "unknown" && state.output?.text.trim()
                ? "blocked"
                : row.status;
            const Icon = row.native.agent === "codex" ? OpenAI : ClaudeAI;
            const title =
              row.native.caption ?? state.titles.get(key) ?? label + " · " + row.address;
            return (
              <Tooltip key={key}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-testid={"native-chat-" + row.address}
                      data-alma-thread=""
                      onClick={() => {
                        close();
                        state.select(row);
                      }}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "my-0.5 flex h-(--ag-row-height) w-full min-w-0 cursor-pointer items-center gap-2 rounded-(--ag-row-radius) px-2 text-left text-ui-body hover:bg-accent",
                        active && "bg-(--ag-row-selected) font-medium",
                        row.status === "finished" && "text-muted-foreground",
                      )}
                    >
                      {row.native.parent ? (
                        <CornerDownRightIcon className="ml-1 size-3 shrink-0 text-muted-foreground" />
                      ) : null}
                      <Icon className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <span
                        className={cn(
                          "shrink-0 text-2xs",
                          status === "blocked"
                            ? "text-warning-foreground"
                            : "text-muted-foreground",
                        )}
                      >
                        {row.native.archived
                          ? gt("History")
                          : status === "idle" || status === "done"
                            ? ""
                            : labels[status]}
                      </span>
                    </button>
                  }
                />
                <TooltipPopup side="right">
                  {label + " · " + row.address + " · " + title + " · " + labels[status]}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </div>
      )}
    </section>
  );
}
