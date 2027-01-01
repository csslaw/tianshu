import * as Hash from "effect/Hash";
import type { HerdrTerminal } from "@t3tools/contracts";
import { CornerDownRightIcon } from "lucide-react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useSidebar } from "../components/ui/sidebar";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects } from "../state/entities";
import { useAlmaLayout } from "../workbenchMode";
import { cn } from "../lib/utils";
import { useHerdr } from "./HerdrProvider";
import { useStatusLabel } from "./HerdrSidebar";
import { HerdrAgentIcon, agentName } from "./herdrAgentMeta";
import type { NativeChatRow } from "./nativeSidebar.logic";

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

export function NativeSidebarRow({
  row,
  active,
  showProjectLabel = false,
  onSelect,
}: {
  row: NativeChatRow;
  active: boolean;
  showProjectLabel?: boolean;
  onSelect: (terminal: HerdrTerminal) => void;
}) {
  const labels = useStatusLabel();
  const alma = useAlmaLayout();
  const { isMobile, setOpenMobile } = useSidebar();
  const label = agentName(row.agent);
  const statusText =
    row.statusKind === "needs-input"
      ? labels.blocked
      : row.statusKind === "error"
        ? labels.error
        : row.statusKind === "working"
          ? labels.working
          : "";
  const tooltipStatus = row.statusKind === "archived" ? labels.finished : statusText || labels.idle;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-testid={"native-chat-" + row.terminal.address}
            data-alma-thread={alma ? "" : undefined}
            data-active={active}
            data-slot="sidebar-menu-sub-button"
            data-sidebar="menu-sub-button"
            data-size="sm"
            aria-current={active ? "page" : undefined}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              onSelect(row.terminal);
            }}
            className={cn(
              "relative isolate flex h-8 w-full min-w-0 cursor-pointer select-none items-center gap-2 overflow-hidden rounded-md px-2 text-left text-xs outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring group-data-[collapsible=icon]:hidden",
              active
                ? "bg-sidebar-row-active font-medium text-sidebar-foreground hover:bg-sidebar-row-active"
                : row.statusKind === "archived"
                  ? "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            {row.parentAddress ? (
              <CornerDownRightIcon className="ml-1 size-3 shrink-0 text-muted-foreground" />
            ) : null}
            <HerdrAgentIcon agent={row.agent} className="size-3.5 shrink-0" />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                active ? "font-medium" : "font-normal",
              )}
            >
              {row.title}
            </span>
            {showProjectLabel && !row.parentAddress && row.projectLabel ? (
              <span data-go-project="" className="shrink-0 truncate">
                {row.projectLabel}
              </span>
            ) : null}
            {row.statusKind === "needs-input" ? (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
            ) : row.statusKind === "error" ? (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
            ) : row.statusKind === "working" ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
              />
            ) : null}
            {statusText ? (
              <span
                className={cn(
                  "shrink-0 text-2xs",
                  row.statusKind === "needs-input"
                    ? "text-warning-foreground"
                    : row.statusKind === "error"
                      ? "text-destructive-foreground"
                      : "text-muted-foreground",
                )}
              >
                {statusText}
              </span>
            ) : null}
          </button>
        }
      />
      <TooltipPopup side="right">
        {[label, row.projectLabel, row.title, tooltipStatus].filter(Boolean).join(" · ")}
      </TooltipPopup>
    </Tooltip>
  );
}
