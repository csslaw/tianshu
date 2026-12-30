// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;
const platform = HostProcess.Platform.defaultValue();

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
const t3Home = NodePath.join(home, "t3");
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));
const verifyChat = process.env.T3_REQUIRE_HERDR_CHAT === "1";
if (verifyChat) {
  const root = process.env.TIANSHU_HERDR_WORKSPACE;
  if (!root || !NodePath.isAbsolute(root)) throw new Error("Missing isolated chat workspace.");
  const sample = new NodeSqlite.DatabaseSync(NodePath.join(t3Home, "userdata/statev2.sqlite"));
  try {
    sample
      .prepare("UPDATE projection_projects SET workspace_root = ? WHERE project_id = ?")
      .run(root, "launch-check-project");
  } finally {
    sample.close();
  }
}
// A fixed-date migration fixture would otherwise age out of the sidebar after 30 days.
NodeFS.writeFileSync(
  NodePath.join(t3Home, "userdata/settings.json"),
  JSON.stringify({ storageCleanup: { archiveInactiveThreads: false } }),
);

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8192);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        child.stderr?.off("data", onData);
        child.stderr?.resume();
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
try {
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      // Linux CI runners do not allow the Chromium sandbox's user namespaces.
      ...(platform === "linux" ? ["--no-sandbox"] : []),
      ...(platform === "darwin" ? ["--use-mock-keychain"] : []),
      "--remote-debugging-port=0",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      env: {
        ...process.env,
        XDG_CONFIG_HOME: NodePath.join(home, ".config"),
        XDG_DATA_HOME: NodePath.join(home, ".local/share"),
        T3CODE_DESKTOP_USER_DATA_DIR: NodePath.join(home, "profile"),
        T3CODE_HOME: t3Home,
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DISABLE_AUTO_UPDATE: "true",
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const first =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  // The optional splash is a data URL and closes when the workbench opens.
  await first
    .waitForURL((url) => url.protocol !== "about:", {
      waitUntil: "commit",
      timeout: STEP_TIMEOUT_MS,
    })
    .catch((error: unknown) => {
      if (!first.isClosed()) throw error;
    });
  const page =
    first.isClosed() || first.url().startsWith("data:")
      ? (context.pages().find((candidate) => candidate !== first && !candidate.isClosed()) ??
        (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS })))
      : first;
  try {
    step = `finding "${THREAD_TITLE}" in the sidebar`;
    const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
    await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    step = "opening the thread";
    await thread.click();
    await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    const verifyHerdr = verifyChat || process.env.T3_REQUIRE_HERDR_TRIAL === "1";
    const verifyGo = verifyHerdr || process.env.T3_REQUIRE_ALMA_GO === "1";
    const switchLayout = async () => {
      await page.getByTestId("workbench-more").click({ timeout: STEP_TIMEOUT_MS });
      await page.getByTestId("workbench-go-toggle").click({ timeout: STEP_TIMEOUT_MS });
    };
    if (verifyHerdr) {
      step = "checking the preview starts in Alma Go and reaches its independent Core";
      await page.locator("[data-alma-go]").waitFor({ timeout: STEP_TIMEOUT_MS });
      if (verifyChat) {
        step = "opening a native draft from the chat sidebar without running a real model";
        await page.getByTestId("native-new-chat").click({ timeout: STEP_TIMEOUT_MS });
        const compose = page.getByTestId("native-draft");
        await compose.getByTestId("native-model-picker").click({ timeout: STEP_TIMEOUT_MS });
        await page.getByTestId("native-choose-codex").click({ timeout: STEP_TIMEOUT_MS });
        await page.getByTestId("native-choose-claude").click({ timeout: STEP_TIMEOUT_MS });
        await page.keyboard.press("Escape");
        const unsent = "Keep this draft when switching composers";
        await compose.getByTestId("native-text").fill(unsent);
        await compose.getByTestId("native-more").click({ timeout: STEP_TIMEOUT_MS });
        await page.getByText(unsent).waitFor({ timeout: STEP_TIMEOUT_MS });
        await thread.click({ timeout: STEP_TIMEOUT_MS });
        await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
        console.log("Desktop native chat check passed with both agents and draft transfer.");
      }
      const modes = page.locator('[data-alma-switch] [role="radio"]');
      await modes.last().click({ timeout: STEP_TIMEOUT_MS });
      for (const agent of ["claude", "codex"]) {
        await page.getByTestId("native-start-" + agent).waitFor({ timeout: STEP_TIMEOUT_MS });
      }
      await modes.first().click({ timeout: STEP_TIMEOUT_MS });
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
      await switchLayout();
      console.log(
        "Desktop Herdr check passed with both launchers available. No model was started.",
      );
    }
    const draft = "Unsent desktop draft";
    if (verifyGo) {
      step = "checking the original layout and switching to Alma Go";
      await page.locator("[data-alma-rail]").waitFor({ timeout: STEP_TIMEOUT_MS });
      const editor = page.locator('[data-chat-composer-body] [contenteditable="true"]').first();
      await editor.click();
      await page.keyboard.type(draft);
      await switchLayout();
      await page.locator('[data-go-tool="details"]').waitFor({ timeout: STEP_TIMEOUT_MS });
      await page.getByText(draft).waitFor({ timeout: STEP_TIMEOUT_MS });
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    }
    const reader = page.getByTestId("alma-reader-toggle");
    if (process.env.T3_REQUIRE_ALMA_READER === "1" || (await reader.isVisible())) {
      step = "painting the first Alma frame";
      await reader.click({ timeout: STEP_TIMEOUT_MS });
      const viewport = page.getByTestId("alma-reader").locator('iframe[data-ready="true"]');
      await viewport.waitFor({ timeout: STEP_TIMEOUT_MS });
      step = "returning to the original timeline";
      await reader.click({ timeout: STEP_TIMEOUT_MS });
      await viewport.waitFor({ state: "detached", timeout: STEP_TIMEOUT_MS });
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    }
    if (verifyGo) {
      step = "returning from Alma Go with the same conversation and draft";
      await switchLayout();
      await page.locator("[data-alma-rail]").waitFor({ timeout: STEP_TIMEOUT_MS });
      await page.getByText(draft).waitFor({ timeout: STEP_TIMEOUT_MS });
      await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
      console.log("Desktop Alma Go check passed with the original conversation and draft.");
    }
  } catch (error) {
    try {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
    } catch (artifactError) {
      console.error("Could not save the smoke check screenshot.", artifactError);
    }
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  console.error(error instanceof Error ? error.message : error);
  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    const logs = NodePath.join(t3Home, "userdata/logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
      const serverLog = NodePath.join(logs, "server-child.log");
      if (NodeFS.existsSync(serverLog)) {
        console.error("\nLast backend output (server-child.log):");
        console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
      }
    }
  } catch (artifactError) {
    console.error("Could not save smoke check artifacts.", artifactError);
  }
  process.exitCode = 1;
} finally {
  if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // Let the app quit cleanly, but a hung app never does; kill it so the job does not wait.
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    const graceMs = platform === "darwin" ? 30_000 : 10_000;
    await Promise.race([exited, NodeTimersPromises.setTimeout(graceMs, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  // Electron's network helper can inherit stderr and outlive the main process.
  child?.stderr?.destroy();
  // Closing while the app still runs can wait 30s for a reply that never comes.
  await browser?.close().catch(() => {});
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
