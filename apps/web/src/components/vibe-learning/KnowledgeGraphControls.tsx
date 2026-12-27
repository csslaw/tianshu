import { useGT } from "gt-react";
import { ArrowLeftIcon, FocusIcon, RotateCcwIcon, SearchIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
import { useUiText } from "~/i18n/useUiText";
import { type GraphColorMode, type KnowledgeGraph } from "./knowledgeGraphLayout";
import type { GraphPoint } from "./knowledgeGraphView";

export interface GraphPreferences {
  readonly mode: GraphColorMode;
  readonly nodeSize: number;
  readonly lines: number;
  readonly labels: number;
  readonly orphans: boolean;
  readonly arrows: boolean;
}

export const defaults: GraphPreferences = {
  mode: "plain",
  nodeSize: 1,
  lines: 1,
  labels: 1,
  orphans: true,
  arrows: false,
};

export function GraphDisplay(props: {
  readonly value: GraphPreferences;
  readonly onChange: (preferences: GraphPreferences) => void;
  readonly shuffle: () => void;
  readonly orphanCount: number;
  readonly canHide: boolean;
}) {
  const gt = useGT();
  const uiText = useUiText();
  const v = props.value;
  const change = (patch: Partial<GraphPreferences>) => props.onChange({ ...v, ...patch });
  const modes = [
    ["plain", gt("Monochrome")],
    ["domain", uiText("Color: Domain")],
    ["cluster", uiText("Color: Community")],
    ["mastery", uiText("Color: Mastery")],
  ] as const;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("Graph settings")}
            title={gt("Graph settings")}
          />
        }
      >
        <Settings2Icon />
      </PopoverTrigger>
      <PopoverPopup width="sm" padding="compact" align="end" side="bottom">
        <div className="flex flex-col gap-3 px-3 py-1 text-xs">
          <div className="flex items-center justify-between">
            <PopoverTitle>{gt("Graph settings")}</PopoverTitle>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() => props.onChange(defaults)}
            >
              {uiText("Reset")}
            </Button>
          </div>
          <label className="flex items-center justify-between gap-2">
            {uiText("Color")}
            <select
              className="min-w-0 max-w-40 rounded-md border border-border bg-background px-2 py-1"
              value={v.mode}
              onChange={(e) => change({ mode: e.currentTarget.value as GraphColorMode })}
            >
              {modes.map(([mode, text]) => (
                <option key={mode} value={mode}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2">
            {gt("Show arrows")}
            <Switch size="sm" checked={v.arrows} onCheckedChange={(arrows) => change({ arrows })} />
          </label>
          {props.orphanCount > 0 && (
            <label className="flex items-center justify-between gap-2">
              {gt("Isolated nodes ({count})", { count: props.orphanCount })}
              <Switch
                size="sm"
                checked={v.orphans || !props.canHide}
                disabled={!props.canHide}
                onCheckedChange={(orphans) => change({ orphans })}
              />
            </label>
          )}
          <div className="space-y-3 border-y border-border/60 py-3">
            {(
              [
                ["labels", gt("Label density"), 0],
                ["nodeSize", gt("Node size"), 0.5],
                ["lines", gt("Link thickness"), 0.2],
              ] as const
            ).map(([key, label, min]) => (
              <label key={key} className="flex items-center justify-between gap-3">
                <span>{label}</span>
                <input
                  type="range"
                  className="h-1 w-24 shrink-0 cursor-pointer accent-primary"
                  min={min}
                  step={0.1}
                  max={2}
                  value={v[key]}
                  onChange={(e) => change({ [key]: e.currentTarget.valueAsNumber })}
                />
              </label>
            ))}
          </div>
          <div className="flex justify-end">
            <Button type="button" size="xs" variant="ghost" onClick={props.shuffle}>
              <RotateCcwIcon />
              {uiText("Re-layout")}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function GraphFinder(props: {
  readonly graph: KnowledgeGraph;
  readonly points: readonly GraphPoint[];
  readonly onFind: (node: GraphPoint) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const value = query.trim().toLowerCase();
  const matches = open
    ? props.points.filter((p) => {
        if (!value) return true;
        const { node } = props.graph.getNodeAttributes(p.id);
        return [node.title, node.id, ...node.aliases].some((t) => t.toLowerCase().includes(value));
      })
    : [];
  function find(point: GraphPoint) {
    setOpen(false);
    setQuery("");
    props.onFind(point);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button type="button" variant="ghost-muted" size="xs" aria-label={gt("Find a node")} />
        }
      >
        <SearchIcon />
        <span className="hidden @min-[26rem]/map:inline">{gt("Find a node")}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" width="sm" padding="compact">
        <div className="space-y-1 px-2">
          <Input
            aria-label={gt("Find a node")}
            placeholder={gt("Find a node")}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && matches[0]) {
                e.preventDefault();
                find(matches[0]);
              }
            }}
          />
          <div className="max-h-64 overflow-y-auto">
            {matches.length === 0 && (
              <p className="p-3 text-sm text-muted-foreground">{gt("No matching nodes.")}</p>
            )}
            {matches.map((p) => (
              <button
                key={p.id}
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent"
                onClick={() => find(p)}
              >
                <span className="truncate">{props.graph.getNodeAttribute(p.id, "node").title}</span>
                <span className="tabular-nums text-muted-foreground">{p.degree}</span>
              </button>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function LocalGraphControls(props: {
  readonly local: boolean;
  readonly depth: number;
  readonly onDepth: (value: number) => void;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  if (!props.local)
    return (
      <Button variant="ghost" size="xs" type="button" onClick={props.onToggle}>
        <FocusIcon />
        {gt("Local graph")}
      </Button>
    );
  return (
    <>
      <Button type="button" size="xs" variant="ghost" onClick={props.onToggle}>
        <ArrowLeftIcon />
        {gt("Global graph")}
      </Button>
      <span className="mx-1 h-3.5 border-l border-border" />
      {[1, 2, 3].map((n) => (
        <Button
          type="button"
          key={n}
          size="icon-xs"
          variant={props.depth === n ? "secondary" : "ghost-muted"}
          aria-label={gt("Depth {depth}", { depth: n })}
          aria-pressed={props.depth === n}
          onClick={() => props.onDepth(n)}
        >
          {n}
        </Button>
      ))}
    </>
  );
}
