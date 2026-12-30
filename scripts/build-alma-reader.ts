// @effect-diagnostics nodeBuiltinImport:off -- optional local Go build, outside normal client startup.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import { format } from "vite-plus/fmt";

import source from "../integrations/alma/source.json" with { type: "json" };
import { fetchAlma } from "./sync-alma.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    from: { type: "string" },
    update: { type: "string" },
    "check-design": { type: "boolean" },
    "sync-sessions": { type: "boolean" },
  },
});
if (values["check-design"] && values.update)
  throw new Error("Check and update the design separately.");
const root = NodePath.resolve(import.meta.dirname, "..");
const project = NodePath.join(root, "integrations/alma");
const target = NodePath.join(root, "apps/web/src/alma");
const output = NodePath.join(target, "compiled");
const commit = values.update ?? source.commit;
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Pin a reviewed Alma commit.");
const repository = values.from ?? fetchAlma(root);
const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: repository,
    encoding: "utf8",
  });
if (values.update) git("merge-base", "--is-ancestor", source.commit, commit);
const desktopTree = git("rev-parse", commit + ":desktop-native").trim();
if (!values.update && source.desktopTree !== desktopTree)
  throw new Error("Alma desktop source does not match its lock.");
const license = NodeFS.readFileSync(NodePath.join(target, "upstream/LICENSE"), "utf8");
if (
  git("show", commit + ":LICENSE") !== license ||
  /^notice(?:\.|$)/im.test(git("ls-tree", "--name-only", commit))
) {
  throw new Error("Review the Alma license and notices before building.");
}

const sessionsPath = NodePath.join(root, "apps/server/src/herdr/almaSessions.ts");

async function sessionHelpers() {
  const source = (name: string) => git("show", commit + ":electron/herdr/" + name + ".ts");
  const claude = source("claude-session");
  const codex = source("codex-session");
  const agy = source("agy-session");
  const pi = source("pi-session");
  const grok = source("grok-history");
  const opencode = source("opencode-history");
  const transcript = source("transcript");
  const restart = source("restart");
  function select(body: string, name: string) {
    const start = body.indexOf("function " + name + "(");
    const end = body.indexOf("\n}", start);
    if (start < 0 || end < 0) throw new Error("Review Alma helper " + name);
    return body.slice(start, end + 2);
  }
  const rollout = codex.match(/^export interface Rollout \{[\s\S]*?^\}/m)?.[0];
  if (!rollout) throw new Error("Review Alma rollout metadata.");
  const expression = transcript.match(/^const RE_CODEX_MEM_CITATION = .+;$/m)?.[0];
  if (!expression) throw new Error("Review Alma citation filter.");
  const wrappers = transcript.match(/^const RE_LEADING_TAG = .+;$/m)?.[0];
  const reminder = transcript.match(/^const RE_SYSTEM_REMINDER = .+;$/m)?.[0];
  if (!wrappers || !reminder) throw new Error("Review Alma context filters.");
  const assistant = select(transcript, "lastAssistantText");
  const block = assistant.slice(assistant.indexOf("    for (let i = lines.length"));
  if (!block.startsWith("    for (let i = lines.length"))
    throw new Error("Review Claude message extraction.");
  const agyUuid = agy.match(/^const UUID = .+;$/m)?.[0];
  if (!agyUuid) throw new Error("Review Alma agy UUID pattern.");
  const piFileType = pi.match(/^export interface PiSessionFile \{[\s\S]*?^\}/m)?.[0];
  if (!piFileType) throw new Error("Review Alma pi session file type.");
  const grokQuery = grok.match(/^const QUERY = .+;$/m)?.[0];
  const grokReminder = grok.match(/^const REMINDER = .+;$/m)?.[0];
  if (!grokQuery || !grokReminder) throw new Error("Review Alma grok context filters.");
  const resumableType = restart.match(/^export type ResumableAgent = .+;$/m)?.[0];
  const table = restart.match(/^interface FlagTable \{[\s\S]*?^\}/m)?.[0];
  const flags = restart.match(
    /^const FLAGS: Record<ResumableAgent, FlagTable> = \{[\s\S]*?^\};/m,
  )?.[0];
  const extraFlags = restart.match(
    /^const EXTRA_FLAGS: Partial<Record<PermissionModeAgent, FlagTable>> = \{[\s\S]*?^\};/m,
  )?.[0];
  const programNames = restart.match(
    /^const PROGRAM_NAMES: Partial<Record<PermissionModeAgent, string\[\]>> = .+;$/m,
  )?.[0];
  const kept = select(restart, "keptFlags");
  const resume = select(restart, "resumeArgs");
  if (
    !resumableType ||
    !table ||
    !flags ||
    !extraFlags ||
    !programNames ||
    !kept.includes("const words =") ||
    !resume.includes("if (agent === 'pi' || agent === 'opencode')") ||
    !resume.endsWith("return [...flags, '--resume', session];\n}")
  )
    throw new Error("Review Alma resume flags.");
  const body = [
    "// @effect-diagnostics nodeBuiltinImport:off",
    "/* Generated from yetone/alma " +
      commit +
      " · electron/herdr/{claude-session,codex-session,agy-session,pi-session,grok-history,opencode-history,transcript,restart}.ts\n" +
      license.trim() +
      "\n*/",
    'import * as NodePath from "node:path";',
    "export " + select(claude, "parseClaudeSessionFile"),
    rollout.slice("export ".length),
    select(codex, "isSideThread"),
    "export " + select(codex, "parseRolloutMeta"),
    select(codex, "isRollout"),
    "export " + select(codex, "parseLsofOpenRollouts"),
    agyUuid,
    select(agy, "presenceConversation").replace(
      "UUID.test(m[1]) ? m[1].toLowerCase()",
      "UUID.test(m[1]!) ? m[1]!.toLowerCase()",
    ),
    "export " +
      select(agy, "parseLsofPresence")
        .replace(
          "writtenAt: (file: string) => number = mtime",
          "writtenAt: (file: string) => number = () => 0",
        )
        .replace(/^\s*seenRoots\.add\(.*\);\n/m, ""),
    piFileType.slice("export ".length),
    "export " +
      select(pi, "ompSessionDirName").replaceAll(
        "typeof path.posix = path",
        "typeof NodePath.posix = NodePath",
      ),
    "export " + select(pi, "piSessionDirName"),
    "export " + select(pi, "piSessionFileName").replace("m[6]", "m[6]!"),
    select(grok, "obj"),
    select(grok, "str"),
    select(grok, "textOf"),
    grokQuery,
    grokReminder,
    "export " + select(grok, "grokUserText").replace("q[1].trim()", "q[1]!.trim()"),
    "export " +
      select(grok, "grokProjectOf")
        .replace("slug.startsWith(cut[1])", "slug.startsWith(cut[1]!)")
        .replace(
          "platform: NodeJS.Platform = process.platform",
          'platform: NodeJS.Platform = NodePath.sep === "\\\\" ? "win32" : "darwin"',
        ),
    "export " + select(opencode, "opencodeTitleMatches"),
    "export " + select(opencode, "opencodeWinDir").replaceAll("path.win32", "NodePath.win32"),
    "type PermissionModeAgent = 'claude' | 'codex' | 'agy' | 'pi' | 'omp' | 'opencode' | 'gemini' | 'grok' | 'devin' | 'amp';",
    resumableType,
    table,
    flags,
    extraFlags,
    programNames,
    kept
      .replaceAll("words[i];", "words[i]!;")
      .replaceAll("words[i])", "words[i]!)")
      .replaceAll("words[i + 1])", "words[i + 1]!)")
      .replaceAll("words[++i])", "words[++i]!)")
      .replaceAll("words[++i];", "words[++i]!;"),
    "export " + resume,
    expression,
    wrappers,
    "export " + reminder,
    "export " + select(transcript, "agyUserText").replace("m[1].trim()", "m[1]!.trim()"),
    "export " + select(transcript, "isMachineMessage"),
    "export " + select(transcript, "isCodexContext"),
    "export " +
      select(transcript, "isGuardianAssessment").replace("fence[1].trim()", "fence[1]!.trim()"),
    "export " + select(transcript, "stripCodexCitations"),
    "export function lastAssistantText(lines: readonly string[]): string {\n" +
      block.replace("lines[i].trim()", "(lines[i] ?? '').trim()"),
  ].join("\n\n");
  const { code, errors } = await format("almaSessions.ts", body);
  if (errors.length) throw new Error("Review Alma session helper syntax.");
  return code;
}

if (values["sync-sessions"]) {
  if (values.update || values["check-design"]) throw new Error("Sync only the locked version.");
  NodeFS.writeFileSync(sessionsPath, await sessionHelpers());
  NodeProcess.stdout.write("Alma native session helpers synchronized from " + commit + "\n");
  NodeProcess.exit(0);
}

const temp = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "alma-reader-")),
);
const desktop = NodePath.join(temp, "desktop-native");
const env = {
  ...NodeProcess.env,
  GOOS: "js",
  GOARCH: "wasm",
  GOWORK: "off",
  GOMAXPROCS: NodeProcess.env.GOMAXPROCS ?? "2",
};
function go(...args: string[]) {
  return NodeChildProcess.execFileSync("go", args, {
    cwd: desktop,
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function notices(overlay: string) {
  const sections = ["Alma desktop UI · https://github.com/yetone/alma/tree/" + commit, license];
  const addFile = (name: string, path: string) => {
    sections.push(name + "\n\n" + NodeFS.readFileSync(path, "utf8"));
  };
  const names = git("ls-tree", "-r", "--name-only", commit, "--", "desktop-native").split("\n");
  for (const name of names) {
    if (
      !/(?:^|\/)(?:LICENSE(?:[-.].*)?|NOTICE|THIRD_PARTY_NOTICES.md|z6w_cjdict_LICENSE.txt)$/i.test(
        name,
      ) ||
      name.includes("mygo/packages/")
    )
      continue;
    addFile(name, NodePath.join(temp, name));
  }
  addFile("Go", NodePath.join(go("env", "GOROOT"), "LICENSE"));
  const modules = go(
    "list",
    "-mod=readonly",
    "-overlay",
    overlay,
    "-tags",
    "mygo_noinspector",
    "-deps",
    "-f",
    "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Dir}}{{end}}{{end}}",
    ".",
  );
  for (const entry of new Set(modules.split("\n"))) {
    if (!entry.trim()) continue;
    const [name, path] = entry.split("\t");
    if (!name || !path || name === "github.com/egoist/mygo") continue;
    const licenses = NodeFS.readdirSync(path).filter((n) =>
      /^(license|notice|copying)(\.(md|txt))?$/i.test(n),
    );
    if (!licenses.length) throw new Error("Review license for " + name);
    for (const file of licenses) addFile(name + " / " + file, NodePath.join(path, file));
  }
  return sections.join("\n\n");
}

// Only run a reviewed revision. Compile the native controls in an overlay,
// without launching a client or giving the renderer access to real preferences.
async function renderDesign() {
  const overlay = NodePath.join(temp, "design-overlay.json");
  const binary = NodePath.join(temp, NodeProcess.platform === "win32" ? "design.exe" : "design");
  NodeFS.writeFileSync(
    overlay,
    JSON.stringify({
      Replace: {
        [NodePath.join(desktop, "main.go")]: NodePath.join(project, "cmd/design.go"),
        [NodePath.join(desktop, "internal/app/tianshu_design.go")]: NodePath.join(
          project,
          "design.go",
        ),
      },
    }),
  );
  NodeChildProcess.execFileSync(
    "go",
    [
      "build",
      "-mod=readonly",
      "-buildvcs=false",
      "-trimpath",
      "-tags",
      "mygo_noinspector",
      "-overlay",
      overlay,
      "-o",
      binary,
      ".",
    ],
    {
      cwd: desktop,
      env: { ...NodeProcess.env, GOWORK: "off", GOMAXPROCS: env.GOMAXPROCS },
      stdio: "inherit",
    },
  );
  const data: unknown = JSON.parse(
    NodeChildProcess.execFileSync(binary, [], {
      cwd: temp,
      encoding: "utf8",
      env: {
        HOME: temp,
        USERPROFILE: temp,
        CFFIXED_USER_HOME: temp,
        XDG_CONFIG_HOME: temp,
        XDG_STATE_HOME: temp,
        LANG: "C",
      },
    }),
  );
  const { code, errors } = await format("workbench.json", JSON.stringify({ commit, design: data }));
  if (errors.length) throw new Error("Alma design is not a valid manifest.");
  return code;
}

function buildReader() {
  const overlay = NodePath.join(temp, "overlay.json");
  NodeFS.writeFileSync(
    overlay,
    JSON.stringify({
      Replace: {
        [NodePath.join(desktop, "main_js.go")]: NodePath.join(project, "cmd/main_js.go"),
        [NodePath.join(desktop, "internal/app/tianshu_reader_js.go")]: NodePath.join(
          project,
          "reader_js.go",
        ),
      },
    }),
  );
  const attribution = notices(overlay);
  const runtime = NodeFS.readFileSync(
    NodePath.join(go("env", "GOROOT"), "lib/wasm/wasm_exec.js"),
    "utf8",
  );
  const wasm = NodePath.join(temp, "reader.wasm");
  go(
    "build",
    "-buildvcs=false",
    "-mod=readonly",
    "-trimpath",
    "-tags",
    "mygo_noinspector",
    "-ldflags",
    "-s -w -X github.com/egoist/mygo.production=1",
    "-overlay",
    overlay,
    "-o",
    wasm,
    ".",
  );
  const bytes = NodeFS.readFileSync(wasm);
  if (!WebAssembly.validate(bytes)) throw new Error("Invalid Alma reader WebAssembly");
  const compressed = NodeZlib.gzipSync(bytes);
  NodeFS.mkdirSync(output, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(output, "version.txt"), "");
  NodeFS.writeFileSync(NodePath.join(output, "runtime.txt"), runtime);
  NodeFS.writeFileSync(NodePath.join(output, "licenses.txt"), attribution);
  NodeFS.writeFileSync(NodePath.join(output, "reader.bin"), compressed);
  NodeFS.writeFileSync(NodePath.join(output, "version.txt"), commit);
  NodeProcess.stdout.write(
    `Alma ${commit}: ${bytes.length} bytes, ${compressed.length} gzipped.\n`,
  );
}

try {
  const archive = NodePath.join(temp, "src.tar");
  // Path filters still prefetch every blob at the commit in a partial clone. Archive the tree itself.
  git("archive", "--format=tar", "--prefix=desktop-native/", "--output=" + archive, desktopTree);
  NodeChildProcess.execFileSync("tar", ["-xf", archive], { cwd: temp });
  const designPath = NodePath.join(project, "workbench.json");
  const design = values.update || values["check-design"] ? await renderDesign() : null;
  if (values["check-design"]) {
    if ((await sessionHelpers()) !== NodeFS.readFileSync(sessionsPath, "utf8"))
      throw new Error("Review native session changes with build:alma --sync-sessions.");
    if (design !== NodeFS.readFileSync(designPath, "utf8"))
      throw new Error("Alma Go workbench changed. Review the native controls before updating.");
    NodeProcess.stdout.write("Alma Go workbench matches " + commit + "\n");
  } else {
    buildReader();
    if (values.update && design) {
      NodeFS.writeFileSync(sessionsPath, await sessionHelpers());
      NodeFS.writeFileSync(designPath, design);
      NodeFS.writeFileSync(
        NodePath.join(project, "source.json"),
        JSON.stringify({ commit, desktopTree }, null, 2) + "\n",
      );
    }
  }
} finally {
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
