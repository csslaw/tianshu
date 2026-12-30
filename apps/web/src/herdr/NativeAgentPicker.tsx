import type { HerdrAgent, HerdrAgentModel, HerdrSnapshot } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSearchInput,
  MenuTrigger,
} from "../components/ui/menu";
import { HerdrAgentIcon, agentName, hasAgentLogo } from "./herdrAgentMeta";

export type LaunchAgent = NonNullable<HerdrSnapshot["launch"]>["agents"][number];

const DEFAULT_MODEL = "__default__";
const SEARCH_THRESHOLD = 8;

export function NativeAgentPicker({
  agents,
  selected,
  model,
  modelLabel,
  disabled,
  onAgentChange,
  onModelChange,
}: {
  agents: readonly LaunchAgent[];
  selected: LaunchAgent;
  model: string | undefined;
  modelLabel: string | undefined;
  disabled: boolean;
  onAgentChange: (agent: HerdrAgent) => void;
  onModelChange: (model: string | undefined) => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const modelList = useRef<HTMLDivElement>(null);
  const models: readonly HerdrAgentModel[] = selected.models ?? [];
  const query = search.trim().toLowerCase();
  const groups = new Map<string, HerdrAgentModel[]>();
  for (const entry of models) {
    const texts = [entry.id, entry.label, entry.group];
    if (query && !texts.some((text) => text?.toLowerCase().includes(query))) continue;
    const key = entry.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const name = agentName(selected.agent);
  const description = modelLabel ? `${name} · ${modelLabel}` : name;
  const defaultModel = selected.defaultModel ?? selected.model;

  const modelItem = (entry: HerdrAgentModel) => (
    <MenuRadioItem
      key={entry.id}
      value={entry.id}
      closeOnClick
      data-testid={"native-model-" + entry.id}
    >
      <span className="block truncate">{entry.label ?? entry.id}</span>
    </MenuRadioItem>
  );

  return (
    <Menu
      onOpenChange={(open) => {
        if (!open) setSearch("");
      }}
    >
      <MenuTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            data-testid="native-model-picker"
            aria-label={description}
            title={description}
            disabled={disabled}
          />
        }
      >
        <HerdrAgentIcon agent={selected.agent} />
        <span className="max-w-44 truncate text-foreground">
          {modelLabel && hasAgentLogo(selected.agent) ? modelLabel : description}
        </span>
        <ChevronDownIcon className="size-3 shrink-0" />
      </MenuTrigger>
      <MenuPopup align="start" className="w-96">
        <div className="flex h-72 min-w-0">
          <div className="w-36 shrink-0 overflow-y-auto border-r border-border/60 pr-1">
            <MenuRadioGroup
              aria-label={gt("Agent")}
              value={selected.agent}
              onValueChange={(agent: HerdrAgent) => {
                setSearch("");
                onAgentChange(agent);
              }}
            >
              {agents.map((entry) => (
                <MenuRadioItem
                  key={entry.agent}
                  value={entry.agent}
                  closeOnClick={false}
                  data-testid={"native-choose-" + entry.agent}
                  title={entry.launcher}
                >
                  <span className="flex items-center gap-2">
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      <HerdrAgentIcon agent={entry.agent} />
                    </span>
                    <span className="truncate">{agentName(entry.agent)}</span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </div>
          <div className="flex min-w-0 flex-1 flex-col pl-1">
            {models.length > SEARCH_THRESHOLD ? (
              <MenuSearchInput
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  // The menu's own arrow order starts at the agents, not at the search results.
                  const first =
                    modelList.current?.querySelector<HTMLElement>("[role=menuitemradio]");
                  if (event.key === "ArrowDown") first?.focus();
                  else if (event.key === "Enter" && query) first?.click();
                  else return;
                  event.preventDefault();
                  event.stopPropagation();
                }}
                placeholder={gt("Search models…")}
                aria-label={gt("Search models…")}
              />
            ) : null}
            <MenuRadioGroup
              ref={modelList}
              aria-label={gt("Model")}
              value={model ?? DEFAULT_MODEL}
              onValueChange={(value: string) =>
                onModelChange(value === DEFAULT_MODEL ? undefined : value)
              }
              className="min-h-0 flex-1 overflow-y-auto"
            >
              {query ? null : (
                <MenuRadioItem
                  value={DEFAULT_MODEL}
                  closeOnClick
                  data-testid="native-model-default"
                >
                  <span className="flex items-center">
                    {gt("Default")}
                    {defaultModel ? (
                      <span className="ms-auto min-w-0 truncate ps-4 text-xs text-secondary-label">
                        {defaultModel}
                      </span>
                    ) : null}
                  </span>
                </MenuRadioItem>
              )}
              {query && groups.size === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  {gt("No models match.")}
                </p>
              ) : null}
              {[...groups].map(([group, entries]) =>
                group ? (
                  <MenuGroup key={group}>
                    <MenuGroupLabel>{group}</MenuGroupLabel>
                    {entries.map(modelItem)}
                  </MenuGroup>
                ) : (
                  entries.map(modelItem)
                ),
              )}
            </MenuRadioGroup>
          </div>
        </div>
      </MenuPopup>
    </Menu>
  );
}
