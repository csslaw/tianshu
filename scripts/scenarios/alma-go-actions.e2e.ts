/// <reference lib="dom" />
import type { RuntimeMode } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "Alma Go uses the server's approval, panels and workspace tools",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const setMode = (defaultRuntimeMode: RuntimeMode) =>
      runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
          const current = yield* client["server.getSettings"]({});
          yield* client["server.updateSettings"]({ patch: { defaultRuntimeMode } });
          return current.defaultRuntimeMode;
        }).pipe(Effect.scoped),
      );
    const original = await setMode("approval-required");
    try {
      const project = await t3.project("Studio", { "checklist.txt": "# Milestones\n" });
      const approval = await t3.thread({
        project,
        title: "A pending action",
        model: "approval",
        messages: ["Check with me first."],
      });
      const toggle = async () => {
        await screen.getByTestId("workbench-more").tap();
        await screen.getByTestId("workbench-go-toggle").tap();
      };
      await browser.setViewport({ width: 1280, height: 820 });
      await browser.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await t3.open(approval);
      await expect(screen.getByTestId("workbench-more")).toBeVisible({ timeout: 90_000 });
      await toggle();
      const bar = browser.locator("[data-plan-capsule] button.plan-bar");
      await expect(bar).toBeVisible();
      const collapsed = browser.locator("[data-plan-capsule] button.plan-bar[aria-expanded=false]");
      if (await collapsed.isVisible()) await collapsed.tap();
      const stage = browser.locator(
        "[data-plan-capsule] [data-stage-id][data-current=true] button.plan-stage-row",
      );
      await expect(stage).toBeVisible();
      if (
        await browser
          .locator(
            "[data-plan-capsule] [data-current=true] button.plan-stage-row[aria-expanded=false]",
          )
          .isVisible()
      )
        await stage.tap();
      const approve = browser.locator('[data-approval-id] button[data-decision="accept"]');
      await expect(approve).toBeVisible();
      await app.screenshot("pending");
      await expect(screen.getByTestId("alma-reader-toggle")).not.toBeVisible();
      await approve.tap();
      await expect(
        screen.getByText("Created the requested probe file.", { exact: false }),
      ).toBeVisible();
      const tool = (name: string) => browser.locator('[data-go-tool="' + name + '"]');
      await expect(tool("terminal")).toBeVisible();
      await tool("terminal").tap();
      await expect(browser.locator('[data-terminal-owner="drawer"]')).toBeVisible();
      await app.screenshot("terminal");
      await tool("terminal").tap();
      await expect(browser.locator('[data-terminal-owner="drawer"]')).not.toBeVisible();
      for (const name of ["files", "changes", "plan", "browser", "panel"]) {
        await tool(name).tap();
        const panel = browser
          .locator('[data-preview-panel-mode="inline"]:not([data-workspace-unavailable])')
          .first();
        await expect(panel).toBeVisible();
        if (name === "files") {
          // The tree and editor each live in a shadow root.
          await expect
            .poll(() =>
              browser.evaluate(() => {
                for (const host of document.querySelectorAll("*")) {
                  const item = host.shadowRoot?.querySelector<HTMLElement>(
                    '[data-item-path="checklist.txt"]',
                  );
                  if (item) {
                    item.click();
                    return true;
                  }
                }
                return false;
              }),
            )
            .toBe(true);
          await expect
            .poll(() =>
              browser.evaluate(
                () =>
                  Array.from(document.querySelectorAll("*")).some((host) =>
                    host.shadowRoot
                      ?.querySelector("[data-content]")
                      ?.textContent?.includes("Milestones"),
                  ) ||
                  (document
                    .querySelector("[data-preview-panel-mode]")
                    ?.textContent?.includes("Milestones") ??
                    false),
              ),
            )
            .toBe(true);
        }
        if (name === "browser" || name === "panel") {
          await expect(
            screen.getByRole("textbox", /Search or enter URL|搜索或输入 URL/).first(),
          ).toBeVisible();
        }
        await app.screenshot(name);
        await browser.locator("[data-panel-layout-controls] [data-right-panel-toggle]").tap();
        await expect(panel).not.toBeVisible();
      }
      for (const control of ["orchestration", "workflows", "swarm"]) {
        await browser
          .locator("[data-composer-" + control + "]")
          .first()
          .tap();
        const dialog = screen.getByRole("dialog").first();
        await expect(dialog).toBeVisible();
        await app.screenshot(control);
        await browser.keyboard.press("Escape");
        await expect(dialog).not.toBeVisible();
      }
    } finally {
      await setMode(original);
    }
  },
);
