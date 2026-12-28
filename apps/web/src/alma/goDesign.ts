import { design } from "../../../../integrations/alma/workbench.json";

export type GoIcon = keyof typeof design.icons;

function variables(values: Record<string, number | string>) {
  return Object.entries(values)
    .map(([key, value]) => `--ag-${key}:${typeof value === "number" ? value + "px" : value};`)
    .join("");
}

const mask = (png: string) => "url(data:image/png;base64," + png + ")";
const navigation = Object.entries(design.navigation)
  .map(([name, png]) => `[data-alma-header] [data-go-nav="${name}"] {--ag-glyph:${mask(png)};}`)
  .join("");

const { composer } = design;
function padding(edge: keyof typeof composer.compact) {
  const a = composer.compact[edge];
  const b = composer.wide[edge];
  const slope = (b - a) / (composer.to - composer.from);
  return `clamp(${a}px, calc(${a}px + (100cqi - ${composer.from}px) * ${slope}), ${b}px)`;
}

// Dialogs and the mobile sidebar are portals outside the workspace.
export const goDesign = `:root {${variables(design.metrics)}${variables(design.light)}
--ag-weight:${design.weight};--ag-normal:${design.normal};
--ag-inset-start:${padding("left")};--ag-inset-end:${padding("right")};--ag-inset-bottom:${padding("bottom")};
--ag-list-start:${composer.listLeft}px;--ag-list-end:${composer.listRight}px;}
:root.dark {${variables(design.dark)}}
${navigation}`;

export const goIcon = (key: GoIcon) => ({ maskImage: mask(design.icons[key]) });

export function stripCapacity(width: number) {
  return design.widths.filter((minimum) => minimum <= width).length;
}

export function stripWidth(count: number) {
  return design.widths[count - 1] ?? design.widths.at(-1);
}
