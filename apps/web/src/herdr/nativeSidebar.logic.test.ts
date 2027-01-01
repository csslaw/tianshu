import {
  EnvironmentId,
  ProjectId,
  type HerdrSnapshot,
  type HerdrTerminal,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  deriveNativeChatRows,
  filterNativeChatRowsByProject,
  filterNativeChatRowsByQuery,
  mergeChronologicalRows,
  nativeAttentionRows,
  nativeWorkingRows,
} from "./nativeSidebar.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");

function terminal(
  overrides: Partial<HerdrTerminal> & Pick<HerdrTerminal, "address">,
): HerdrTerminal {
  return {
    createdAt: 1000,
    updatedAt: 2000,
    title: "fallback",
    program: "claude",
    workspace: "alpha",
    status: "idle",
    exitCode: null,
    native: {
      agent: "claude",
      parent: null,
      projectId: PROJ_A,
    },
    ...overrides,
  };
}

function makeSnapshot(terminals: HerdrTerminal[]): HerdrSnapshot {
  return {
    coreId: "core-1",
    version: "1",
    terminals,
    hiddenFinished: 0,
    output: null,
  };
}

describe("nativeSidebar logic", () => {
  it("derives unified rows with title precedence, project fallback, and unknown-with-output escalation", () => {
    const t1 = terminal({
      address: "t1",
      updatedAt: 5000,
      status: "unknown",
      native: {
        agent: "claude",
        parent: null,
        projectId: PROJ_A,
      },
    });
    const t2 = terminal({
      address: "t2",
      updatedAt: 4000,
      status: "finished",
      workspace: "archived-ws",
      native: {
        agent: "codex",
        parent: null,
        projectId: PROJ_B,
        caption: "Saved caption",
        archived: true,
      },
    });
    const t3 = terminal({
      address: "t3",
      updatedAt: 3000,
      status: "working",
      native: {
        agent: "agy",
        parent: null,
        projectId: ProjectId.make("proj-unlisted"),
      },
    });
    const rows = deriveNativeChatRows({
      snapshot: makeSnapshot([t1, t2, t3]),
      titles: new Map([["t1.1000.core-1", "Tracked title"]]),
      projects: [
        { environmentId: ENV_ID, id: PROJ_A, title: "Alpha Project" },
        { environmentId: ENV_ID, id: PROJ_B, title: "Beta Project" },
      ],
      environmentId: ENV_ID,
      selectedAddress: "t1",
      outputText: "Waiting for approval",
    });

    expect(rows.map((r) => [r.terminal.address, r.title, r.projectLabel, r.statusKind])).toEqual([
      ["t1", "Tracked title", "Alpha Project", "needs-input"],
      ["t2", "Saved caption", "Beta Project", "archived"],
      ["t3", "Antigravity · t3", "alpha", "working"],
    ]);
  });

  it("sorts attention rows with needs-input before error and filters working rows", () => {
    const rows = deriveNativeChatRows({
      snapshot: makeSnapshot([
        terminal({ address: "t1", updatedAt: 9000, status: "error" }),
        terminal({ address: "t2", updatedAt: 1000, status: "blocked" }),
        terminal({ address: "t3", updatedAt: 5000, status: "blocked" }),
        terminal({ address: "t4", updatedAt: 3000, status: "working" }),
        terminal({ address: "t5", updatedAt: 7000, status: "working" }),
      ]),
      titles: new Map(),
      projects: [],
      environmentId: ENV_ID,
      selectedAddress: null,
      outputText: null,
    });

    expect(nativeAttentionRows(rows).map((r) => r.terminal.address)).toEqual(["t3", "t2", "t1"]);
    expect(nativeWorkingRows(rows).map((r) => r.terminal.address)).toEqual(["t5", "t4"]);
  });

  it("filters rows by multi-token query and scoped project keys", () => {
    const rows = deriveNativeChatRows({
      snapshot: makeSnapshot([
        terminal({
          address: "t1",
          workspace: "media",
          native: { agent: "codex", parent: null, projectId: PROJ_A, caption: "Fix Emby sync" },
        }),
        terminal({
          address: "t2",
          workspace: "legal",
          native: { agent: "claude", parent: null, projectId: PROJ_B, caption: "Draft outline" },
        }),
      ]),
      titles: new Map(),
      projects: [
        { environmentId: ENV_ID, id: PROJ_A, title: "Media Hub" },
        { environmentId: ENV_ID, id: PROJ_B, title: "Case Docs" },
      ],
      environmentId: ENV_ID,
      selectedAddress: null,
      outputText: null,
    });

    expect(filterNativeChatRowsByQuery(rows, "codex emby").map((r) => r.terminal.address)).toEqual([
      "t1",
    ]);
    expect(filterNativeChatRowsByQuery(rows, "case claude").map((r) => r.terminal.address)).toEqual(
      ["t2"],
    );
    expect(filterNativeChatRowsByQuery(rows, "   ")).toHaveLength(2);
    expect(
      filterNativeChatRowsByProject(rows, new Set([`${ENV_ID}:${PROJ_B}`]), ENV_ID).map(
        (r) => r.terminal.address,
      ),
    ).toEqual(["t2"]);
    expect(filterNativeChatRowsByProject(rows, null, ENV_ID)).toHaveLength(2);
  });

  it("interleaves SDK items and native families chronologically while keeping children below their parent", () => {
    const parent = terminal({ address: "t1", updatedAt: 2000 });
    const child = terminal({
      address: "t2",
      updatedAt: 5000,
      native: { agent: "codex", parent: "t1", projectId: PROJ_A },
    });
    const standalone = terminal({ address: "t3", updatedAt: 1000 });
    const nativeRows = deriveNativeChatRows({
      snapshot: makeSnapshot([parent, child, standalone]),
      titles: new Map(),
      projects: [],
      environmentId: ENV_ID,
      selectedAddress: null,
      outputText: null,
    });
    const sdkItems = [
      { id: "sdk-new", ts: 6000 },
      { id: "sdk-mid", ts: 3000 },
      { id: "sdk-old", ts: 500 },
    ];

    const merged = mergeChronologicalRows(sdkItems, nativeRows, (item) => item.ts);
    expect(
      merged.map((entry) => (entry.kind === "sdk" ? entry.item.id : entry.item.terminal.address)),
    ).toEqual(["sdk-new", "t1", "t2", "sdk-mid", "t3", "sdk-old"]);
  });
});
