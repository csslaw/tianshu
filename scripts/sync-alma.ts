import { format } from "vite-plus/fmt";
import reader from "../integrations/alma/source.json" with { type: "json" };
import { defineUpstreamSource } from "./lib/upstream-source.ts";

// Alma retired its React renderer in f642304e4. Its last React files stay pinned
// independently of updates to the current desktop theme.
const react = "0638cf75e8b56e1f0549473e4e60572a103a3b91";
const native = "desktop-native/internal";
const sources = {
  "palette.css": `${native}/theme/theme.go`,
  "geometry.css": `${native}/app/mg_tokens.go`,
  "chatColumn.ts": "src/lib/chatColumn.ts",
  "status.ts": "src/lib/herdr/models.ts",
  "screenFollow.ts": "src/lib/herdr/screenFollow.ts",
  "screenFollow.test.ts": "src/lib/herdr/screenFollow.test.ts",
  LICENSE: "LICENSE",
};

function between(text: string, start: string, end?: string) {
  const a = text.indexOf(start);
  const b = end === undefined ? text.length : text.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`Review Alma source near ${start}`);
  return text.slice(a, b);
}

function cssVariables(text: string, keys: string[], geometry = false) {
  return keys
    .map((key) => {
      const pattern = geometry
        ? `\\bmg${key}\\s*=\\s*([\\d.]+)\\s`
        : `\\b${key}:\\s*ui\\.Hex\\("(#[\\da-fA-F]{6})"\\)`;
      const value = new RegExp(pattern).exec(text)?.[1];
      if (!value || (geometry && !(Number(value) > 0 && Number(value) < 100)))
        throw new Error(`Review Alma design token ${key}`);
      const variable = key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
      return `--alma${variable}: ${value}${geometry ? "px" : ""};`;
    })
    .join("\n");
}

function measurements(home: string, bubble: string, rail: string, chatWidth: string) {
  function px(name: string, input: string, pattern: RegExp, limit = 1024) {
    const values = pattern.exec(input)?.slice(1);
    if (!values || values.some((v) => !/^\d+(?:\.\d+)?$/.test(v) || Number(v) > limit))
      throw new Error(`Review Alma layout near ${name}`);
    return `--alma-${name}: ${values.map((value) => value + "px").join(" ")};`;
  }
  const hero = between(home, "func (a *App) home(", "\n}");
  const title = between(hero, '"main.heroTitle"', '"main.heroSubtitle"');
  const tools = between(rail, "rail.Absolute()", "Background(");
  const widths = between(chatWidth, "var ccwWidths =", 'const ccwDefault = "standard"');
  return [
    px("chat-standard", widths, /"standard":\s*([1-9]\d*(?:\.\d+)?),/, 2048),
    px("chat-wide", widths, /"wide":\s*([1-9]\d*(?:\.\d+)?),/, 2048),
    px("home-icon", hero, /theme\.AlmaIcon\(\)\)\.Size\(([\d.]+), \1\)/),
    px("home-width", hero, /\.MaxWidth\(([\d.]+)\)\.MinWidth/),
    px("home-title", title, /\.FontSize\(([\d.]+)\)/),
    px("home-line", title, /LineHeight\(([\d.]+)\//),
    px("home-gap", title, /\.Margin\(([\d.]+),/),
    px(
      "bubble-radius",
      bubble,
      /\.Radius\(([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+)\)\.Background\(p\.ChatUserBg\)/,
    ),
    px("rail-right", tools, /Right\(panelW\+([\d.]+)\)/),
    px("rail-top", tools, /Top\(([\d.]+)\)/),
    px("rail-padding", tools, /Padding\(([\d.]+), ([\d.]+)\)/),
    px("rail-gap", tools, /\.Gap\(([\d.]+)\)/),
  ].join("\n");
}

function palettes(source: string) {
  const colors = [
    "Background",
    "Foreground",
    "Card",
    "Popover",
    "Primary",
    "PrimaryForeground",
    "Secondary",
    "SecondaryFg",
    "MutedForeground",
    "Accent",
    "Border",
    "Sidebar",
    "SidebarAccent",
    "SidebarAccFg",
    "RowFg",
    "ComposerBg",
  ];
  return ["Light", "Dark"]
    .map((variant) => {
      const body = between(source, `func ${variant}() *Palette`, "\n}");
      return `${variant === "Dark" ? ".dark " : ""}[data-alma] { ${cssVariables(body, colors)} }`;
    })
    .join("\n");
}

const alma = defineUpstreamSource({
  name: "Alma",
  relatedTree: { path: "desktop-native", id: reader.desktopTree, label: "Alma Go/MyGo" },
  folder: "apps/web/src/alma/upstream",
  url: "https://github.com/yetone/alma.git",
  sources,
  async adapt(name, source, read) {
    const historical = source.startsWith("src/");
    const origin =
      `Adapted from yetone/alma (MIT) ${historical ? react + "/" : ""}${source}` +
      (name === "geometry.css"
        ? ", mainpane.go, mz_user.go, artifacts_rail.go, ccw_chatwidth.go"
        : "");
    const body = read(source, historical ? react : undefined);
    let output = body;
    if (name === "palette.css") output = palettes(body);
    if (name === "geometry.css") {
      const geometry = cssVariables(
        body,
        ["Text", "TextMenu", "TextSub", "RowH", "RowRadius", "IconBtn", "CardRadius"],
        true,
      );
      const sizes = measurements(
        read(`${native}/app/mainpane.go`),
        read(`${native}/app/mz_user.go`),
        read(`${native}/app/artifacts_rail.go`),
        read(`${native}/app/ccw_chatwidth.go`),
      );
      output = `[data-alma] { ${geometry}\n${sizes} }`;
    }
    if (name === "chatColumn.ts") output = between(body, "/** The pane's own inset");
    if (name === "screenFollow.ts") output = between(body, "/** The first and last rows");
    if (name === "screenFollow.test.ts") output = body.replace("'vitest'", '"vite-plus/test"');
    if (name === "status.ts")
      output = between(body, "export type AgentStatus", "export interface HerdrWorkspace").replace(
        /export function agentStatus[^]*?\n\}/,
        "",
      );
    const { code, errors } = await format(name, `/* ${origin} */\n${output}`);
    if (errors.length) throw new Error(`Review syntax in ${source}`);
    return code;
  },
});

export const fetchAlma = alma.fetch;
export const syncAlma = alma.sync;
if (import.meta.main) await alma.run();
