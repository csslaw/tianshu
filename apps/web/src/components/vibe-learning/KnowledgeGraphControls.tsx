import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  FocusIcon,
  ListFilterIcon,
  RotateCcwIcon,
  SearchIcon,
  Settings2Icon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
import { useUiText } from "~/i18n/useUiText";
import type { Direction, GraphColorMode, KnowledgeGraph } from "./knowledgeGraphLayout";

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

type Legend = readonly { readonly type: string; readonly label: string; readonly color: string }[];

export function TypeLegend({ items }: { readonly items: Legend }) {
  return items.map(({ type, label, color }) => (
    <span key={type} className="inline-flex items-center gap-1.5">
      <span className="size-2 rounded-full" style={{ backgroundColor: color }} />
      {label}
    </span>
  ));
}

export function GraphDisplay(props: {
  readonly wiki: boolean;
  readonly legend: Legend;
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
    ["domain", props.wiki ? gt("By type") : uiText("Color: Domain")],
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
              {modes
                .filter(([mode]) => !props.wiki || mode !== "mastery")
                .map(([mode, text]) => (
                  <option key={mode} value={mode}>
                    {text}
                  </option>
                ))}
            </select>
          </label>
          {props.legend.length > 0 && (
            <div className="grid grid-cols-2 gap-2 text-muted-foreground">
              <TypeLegend items={props.legend} />
            </div>
          )}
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
  readonly includeOrphans: boolean;
  readonly onFind: (id: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const value = query.trim().toLowerCase();
  const matches = open
    ? props.graph
        .nodes()
        .flatMap((id) => {
          const node = props.graph.getNodeAttribute(id, "node");
          const degree = props.graph.degree(id);
          if (!props.includeOrphans && !degree) return [];
          const fields = [node.title, id, ...node.aliases].map((s) => s.toLowerCase());
          const rank = fields.includes(value) ? 0 : fields.some((s) => s.startsWith(value)) ? 1 : 2;
          if (rank === 2 && !fields.some((s) => s.includes(value))) return [];
          return [{ id, title: node.title, degree, rank }];
        })
        .sort((a, b) => a.rank - b.rank || b.degree - a.degree)
    : [];
  function find(id: string) {
    setOpen(false);
    setQuery("");
    props.onFind(id);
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
      <PopoverPopup align="start" width="md" padding="compact">
        <div
          className="space-y-1 px-2"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !list.current || !matches.length) return;
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const buttons = Array.from(list.current.querySelectorAll("button"));
            const i = buttons.findIndex((b) => b === e.target);
            const next = e.key === "ArrowDown" ? i + 1 : i < 0 ? buttons.length - 1 : i - 1;
            (buttons[next] ?? input.current)?.focus();
          }}
        >
          <Input
            ref={input}
            aria-label={gt("Find a node")}
            placeholder={gt("Find a node")}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && matches[0]) {
                e.preventDefault();
                find(matches[0].id);
              }
            }}
          />
          <div ref={list} className="max-h-64 overflow-y-auto">
            {matches.length === 0 && (
              <p className="p-3 text-sm text-muted-foreground">{gt("No matching nodes.")}</p>
            )}
            {matches.map((p) => (
              <button
                key={p.id}
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent"
                onClick={() => find(p.id)}
              >
                <span className="truncate">{p.title}</span>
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
  readonly graph: KnowledgeGraph;
  readonly root: string | null;
  readonly depth: number;
  readonly direction: Direction;
  readonly onDirection: (value: Direction) => void;
  readonly allLinks: boolean;
  readonly onAllLinks: (value: boolean) => void;
  readonly onDepth: (value: number) => void;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { graph, root } = props;
  if (!root)
    return (
      <Button variant="ghost" size="xs" type="button" onClick={props.onToggle}>
        <FocusIcon />
        {gt("Local graph")}
      </Button>
    );
  const labels = {
    both: gt("Both directions"),
    incoming: gt("Incoming links"),
    outgoing: gt("Outgoing links"),
  };
  const counts = {
    both: graph.degree(root),
    incoming: graph.getNodeAttribute(root, "incoming"),
    outgoing: graph.filterEdges(root, (_, link) => link.mutual || link.from === root).length,
  };
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label={gt("Global graph")}
        onClick={props.onToggle}
      >
        <ArrowLeftIcon />
        <span className="hidden @min-[22rem]/map:inline">{gt("Global graph")}</span>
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
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant={props.direction === "both" && !props.allLinks ? "ghost-muted" : "secondary"}
              aria-label={gt("Link direction")}
              title={gt("Link direction")}
            />
          }
        >
          <ListFilterIcon />
          <span className="hidden @min-[36rem]/map:inline">{labels[props.direction]}</span>
        </PopoverTrigger>
        <PopoverPopup width="sm" padding="compact" align="start">
          <div className="space-y-1 px-2 text-xs">
            <PopoverTitle>{gt("Link direction")}</PopoverTitle>
            {(["both", "incoming", "outgoing"] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={props.direction === value}
                onClick={() => props.onDirection(value)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-accent aria-pressed:bg-muted aria-pressed:font-medium"
              >
                {labels[value]}
                <span className="text-muted-foreground tabular-nums">{counts[value]}</span>
              </button>
            ))}
            <label className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
              {gt("Show all links between visible nodes")}
              <Switch size="sm" checked={props.allLinks} onCheckedChange={props.onAllLinks} />
            </label>
          </div>
        </PopoverPopup>
      </Popover>
    </>
  );
}
