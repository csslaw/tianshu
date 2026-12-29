import type { ReactNode } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  Columns2Icon,
  SearchIcon,
  SquarePenIcon,
} from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import {
  SidebarStageBackdrop,
  type SidebarStageBackdropVariant,
} from "../components/SidebarStageBackdrop";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { SidebarTrigger, useSidebar } from "../components/ui/sidebar";
import { cn, isMacPlatform } from "../lib/utils";
import { useAlmaGo, useAlmaLayout, useWorkbenchMode } from "../workbenchMode";
import { useEnvironment, usePrimaryEnvironmentId } from "../state/environments";
import { useComposerDraftStore } from "../composerDraftStore";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { NativeChatList } from "../herdr/NativeChatList";
import { trialChat } from "../herdr/nativeChat.logic";

export function WorkbenchLayoutButton({ onChange }: { onChange: () => void }) {
  const alma = useWorkbenchMode((state) => state.alma);
  const go = useWorkbenchMode((state) => state.almaGo);
  const gt = useGT();
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        data-testid="workbench-go-toggle"
        onClick={() => {
          onChange();
          useWorkbenchMode.getState().setAlmaGo(!go);
        }}
      >
        <Columns2Icon />
        {go ? gt("Return to previous layout") : gt("Try Alma Go layout")}
      </Button>
      {!go ? (
        <Button
          size="sm"
          variant="ghost"
          data-testid="workbench-layout-toggle"
          onClick={() => {
            onChange();
            useWorkbenchMode.getState().setAlma(!alma);
          }}
        >
          <Columns2Icon />
          {alma ? gt("Switch to classic layout") : gt("Switch to Alma layout")}
        </Button>
      ) : null}
    </>
  );
}

function MachineLink({ close, pill }: { close: () => void; pill: string | null }) {
  const gt = useGT();
  const navigate = useNavigate();
  const route = useThreadRouteTarget();
  const linked = useParams({ strict: false, select: (params) => params.linkedEnvironmentId });
  const draft = useComposerDraftStore((store) =>
    route?.kind === "draft" ? store.getDraftSession(route.draftId)?.environmentId : null,
  );
  const primary = usePrimaryEnvironmentId();
  // A linked conversation can belong to a machine we have no direct connection to.
  const environmentId =
    route?.kind === "server"
      ? route.threadRef.environmentId
      : route?.kind === "draft"
        ? (draft ?? null)
        : linked
          ? null
          : primary;
  const environment = useEnvironment(environmentId);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-go-machine=""
            aria-label={
              environment?.label ? gt("Connections") + " · " + environment.label : gt("Connections")
            }
            onClick={() => {
              close();
              void navigate({ to: "/settings/connections" });
            }}
          >
            <span className="truncate">{environment?.label ?? gt("Connections")}</span>
            <ChevronDownIcon aria-hidden="true" />
            {pill ? (
              <Badge data-environment-identification="pill" size="sm" variant="secondary">
                {pill}
              </Badge>
            ) : null}
          </button>
        }
      />
      <TooltipPopup side="right">{gt("Connections")}</TooltipPopup>
    </Tooltip>
  );
}

export function AlmaHeader({
  children,
  electron,
  backdrop,
  pill,
  herdr,
}: {
  children?: ReactNode;
  electron: boolean;
  backdrop: SidebarStageBackdropVariant | null;
  pill: string | null;
  herdr: { waiting: number } | undefined;
}) {
  const gt = useGT();
  const back = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebar();
  const alma = useAlmaLayout();
  const go = useAlmaGo();
  const mobileClose = () => {
    if (isMobile) setOpenMobile(false);
  };
  return (
    <>
      <div
        className={cn(
          "relative flex h-(--workspace-topbar-height) shrink-0 items-center justify-end gap-0.5 px-2",
          electron && "drag-region",
        )}
        data-alma-header=""
        data-native-mac={go && electron && isMacPlatform(navigator.platform) ? "" : undefined}
      >
        {backdrop && !go ? <SidebarStageBackdrop variant={backdrop} /> : null}
        {pill && (!go || herdr) && (
          <div className="mr-auto ml-(--workspace-controls-left) min-w-0 overflow-hidden">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pill}
            </Badge>
          </div>
        )}
        <div
          className={cn(
            "relative flex items-center gap-0.5 [-webkit-app-region:no-drag]",
            backdrop && !go && "rounded-lg bg-sidebar",
          )}
        >
          {alma || isMobile ? (
            <SidebarTrigger
              data-go-nav={go ? "toggle" : undefined}
              aria-label={gt("Toggle main sidebar")}
            />
          ) : null}
          {children}
          <Button
            size="icon-sm"
            variant="ghost-muted"
            data-testid="command-palette-trigger"
            data-go-nav={go ? "search" : undefined}
            title={gt("Search projects, threads…")}
            aria-label={gt("Search projects, threads…")}
            onClick={() => {
              mobileClose();
              openCommandPalette();
            }}
          >
            <SearchIcon className="size-4" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            data-go-nav={go ? "new" : undefined}
            title={gt("New thread")}
            aria-label={gt("New thread")}
            onClick={() => {
              mobileClose();
              openCommandPalette({ open: "new-thread-in" });
            }}
          >
            <SquarePenIcon className="size-4" />
          </Button>
        </div>
      </div>
      {go && !herdr ? <MachineLink close={mobileClose} pill={pill ?? backdrop} /> : null}
      {herdr ? (
        <div className="flex items-center gap-1.5 px-2.5 pb-1.5">
          <Button
            size="icon-sm"
            variant="ghost-muted"
            data-testid="herdr-sidebar-back"
            aria-label={gt("Back")}
            onClick={() => {
              mobileClose();
              void back();
            }}
          >
            <ArrowLeftIcon className="size-4" />
          </Button>
          <span className="min-w-0 flex-1 truncate text-ui-body font-medium">
            {gt("Native terminals")}
          </span>
          {herdr.waiting > 0 ? (
            <Badge size="sm" variant="secondary">
              {herdr.waiting}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {go && trialChat && !herdr ? <NativeChatList /> : null}
    </>
  );
}
