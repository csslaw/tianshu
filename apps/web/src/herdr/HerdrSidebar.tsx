import { useGT } from "gt-react";
import type { HerdrTerminal } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  MonitorIcon,
  PlusIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useState } from "react";

import { SidebarChromeFooter, SidebarChromeHeader } from "../components/sidebar/SidebarChrome";
import {
  Select,
  SelectItem,
  SelectTrigger,
  SelectPopup,
  SelectValue,
} from "../components/ui/select";
import { SidebarContent, useSidebar } from "../components/ui/sidebar";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../components/ui/tooltip";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { useHerdr } from "./HerdrProvider";
import { agentName } from "./NativeSession";
import { Button } from "../components/ui/button";
import { terminalGroups } from "./terminalGroups";

export function useStatusLabel() {
  const gt = useGT();
  return {
    blocked: gt("Needs input"),
    working: gt("Working"),
    idle: gt("Idle"),
    done: gt("Done"),
    error: gt("Error"),
    unknown: gt("Running"),
    finished: gt("Finished"),
  } satisfies Record<HerdrTerminal["status"], string>;
}

function TerminalSection({ label, rows }: { label: string; rows: readonly HerdrTerminal[] }) {
  const state = useHerdr();
  const { isMobile, setOpenMobile } = useSidebar();
  const labels = useStatusLabel();
  if (!state || !rows.length) return null;
  return (
    <section className="mt-4" aria-label={label}>
      <h3 className="mb-1.5 px-2 text-2xs font-medium tracking-wide text-muted-foreground">
        {label}
      </h3>
      {rows.map((row) => {
        const active = state.selected?.address === row.address;
        const attention = row.status === "blocked" || row.status === "error";
        const Icon = attention
          ? CircleDotIcon
          : row.status === "finished" && row.exitCode === 0
            ? CheckIcon
            : SquareTerminalIcon;
        return (
          <Tooltip key={row.address}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-pressed={active}
                  data-herdr-address={row.address}
                  className={cn(
                    "mb-0.5 flex h-8 w-full cursor-pointer items-center gap-2 rounded-composer-control px-2 text-left text-ui-body text-sidebar-foreground -outline-offset-2 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                    active &&
                      "bg-card font-medium text-foreground ring-1 ring-foreground/7 ring-inset dark:shadow-sm",
                  )}
                  onClick={() => {
                    state.select(row);
                    if (isMobile) setOpenMobile(false);
                  }}
                >
                  <Icon
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground",
                      attention && "text-warning-foreground",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {row.native
                      ? (row.native.parent ? "↳ " : "") +
                        agentName(row.native.agent) +
                        " · " +
                        row.address
                      : row.title}
                  </span>
                  <span
                    className={cn(
                      "max-w-24 truncate text-2xs font-normal text-muted-foreground",
                      attention && "text-warning-foreground",
                    )}
                  >
                    {row.status === "finished" && row.exitCode !== null
                      ? labels.finished + " · " + row.exitCode
                      : labels[row.status]}
                  </span>
                </button>
              }
            />
            <TooltipPopup side="right">
              {[row.workspace, row.program, row.address, row.title].filter(Boolean).join(" · ")}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </section>
  );
}

function TerminalList() {
  const { isMobile, setOpenMobile } = useSidebar();
  const gt = useGT();
  const state = useHerdr();
  const [workspace, filter] = useState<string | null>(null);
  const rows = state?.snapshot?.terminals ?? [];
  const folders = [...new Set(rows.map((t) => t.workspace).filter(Boolean))].toSorted();
  const active = workspace && folders.includes(workspace) ? workspace : null;
  const groups = terminalGroups(rows, active);
  if (!state) return null;
  const { environments, environment, changeEnvironment, includeFinished, showFinished } = state;
  return (
    <>
      <div className="flex min-w-0 items-center gap-2 px-2 text-ui-body">
        <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" />
        {environments.length > 1 ? (
          <Select
            value={environment.environmentId}
            onValueChange={(id) => {
              const target = environments.find((item) => item.environmentId === id);
              if (target) changeEnvironment(target.environmentId);
            }}
          >
            <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label={gt("Machine")}>
              <SelectValue>{environment.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {environments.map((item) => (
                <SelectItem key={item.environmentId} value={item.environmentId}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="truncate font-medium">{environment.label}</span>
        )}
      </div>
      {state.canControl && (
        <div className="mt-2 px-1">
          <Button
            variant="outline"
            size="sm"
            data-testid="native-new"
            disabled={!!state.pending}
            onClick={() => {
              filter(null);
              state.select(null);
              if (isMobile) setOpenMobile(false);
            }}
          >
            <PlusIcon />
            {gt("New native session")}
          </Button>
        </div>
      )}
      {folders.length ? (
        <div className="mt-4">
          <h3 className="mb-1.5 px-2 text-2xs font-medium tracking-wide text-muted-foreground">
            {gt("Workspaces")}
          </h3>
          <div className="flex flex-wrap gap-0.5" role="group" aria-label={gt("Filter by project")}>
            {[null, ...folders].map((folder) => (
              <button
                key={folder ?? ""}
                type="button"
                aria-pressed={active === folder}
                className="max-w-full cursor-pointer truncate rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/6 aria-pressed:text-foreground"
                onClick={() => {
                  filter(folder);
                  if (folder && state.selected?.workspace !== folder) state.select(null);
                }}
              >
                {folder ?? gt("All")}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <TerminalSection label={gt("Needs my attention")} rows={groups.attention} />
      <TerminalSection label={gt("Working")} rows={groups.working} />
      <TerminalSection label={gt("Other")} rows={groups.settled} />
      {state.snapshot ? (
        <button
          type="button"
          aria-expanded={includeFinished}
          onClick={() => showFinished(!includeFinished)}
          className="mt-4 flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronRightIcon className={cn("size-3", includeFinished && "rotate-90")} />
          {gt("Finished terminals")}
          {state.snapshot.hiddenFinished > 0 ? (
            <span className="ml-auto">{state.snapshot.hiddenFinished}</span>
          ) : null}
        </button>
      ) : null}
      {includeFinished ? <TerminalSection label={gt("Finished")} rows={groups.finished} /> : null}
    </>
  );
}

export function HerdrSidebar() {
  const state = useHerdr();
  const waiting =
    state?.snapshot?.terminals.filter((row) => row.status === "blocked" || row.status === "error")
      .length ?? 0;
  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} herdr={{ waiting }} />
      <SidebarContent>
        <div className="px-2.5 pt-2 pb-6">
          <TerminalList />
        </div>
      </SidebarContent>
      <SidebarChromeFooter />
    </>
  );
}
