import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Columns2Icon, SearchIcon, SquarePenIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import {
  SidebarStageBackdrop,
  type SidebarStageBackdropVariant,
} from "../components/SidebarStageBackdrop";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { SidebarTrigger, useSidebar } from "../components/ui/sidebar";
import { useUiText } from "../i18n/useUiText";
import { cn } from "../lib/utils";
import { useAlmaLayout, useWorkbenchMode } from "../workbenchMode";
import { AlmaSideToggle } from "./upstream/AlmaSideToggle";

export function WorkbenchLayoutButton({ onChange }: { onChange: () => void }) {
  const alma = useWorkbenchMode((state) => state.alma);
  const gt = useGT();
  return (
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
  );
}

export function AlmaHeader({
  electron,
  backdrop,
  pill,
  herdr,
}: {
  electron: boolean;
  backdrop: SidebarStageBackdropVariant | null;
  pill: string | null;
  herdr: { waiting: number } | undefined;
}) {
  const gt = useGT();
  const t = useUiText();
  const navigate = useNavigate();
  const back = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebar();
  const alma = useAlmaLayout();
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
      >
        {backdrop ? <SidebarStageBackdrop variant={backdrop} /> : null}
        {pill && (
          <div className="mr-auto ml-(--workspace-controls-left) min-w-0 overflow-hidden">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pill}
            </Badge>
          </div>
        )}
        <div
          className={cn(
            "relative flex items-center gap-0.5 [-webkit-app-region:no-drag]",
            backdrop && "rounded-lg bg-sidebar",
          )}
        >
          {alma || isMobile ? <SidebarTrigger aria-label={gt("Toggle main sidebar")} /> : null}
          <Button
            size="icon-sm"
            variant="ghost-muted"
            data-testid="command-palette-trigger"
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
      <AlmaSideToggle
        agents={!!herdr}
        waiting={herdr?.waiting}
        icon="/favicon-32x32.png"
        label={gt("Conversations and terminals")}
        name={t("Tianshu")}
        onChange={(herdr) => {
          if (herdr) void navigate({ to: "/herdr" });
          else void back();
        }}
      />
    </>
  );
}
