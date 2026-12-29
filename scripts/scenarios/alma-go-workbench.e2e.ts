import { expect } from "e2e";
import { test, WEB } from "./t3.ts";

test(
  "Alma Go keeps the previous layout, live conversation and tools across window sizes",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("Studio", { "docs/checklist.md": "# Delivery checklist\n" });
    await t3.thread({ project, title: "Release notes", messages: ["Summary"] });
    await t3.thread({ project, title: "Plan the next sprint", messages: ["Schedule"] });
    const chat = await t3.thread({
      project,
      title: "Review the latest changes",
      messages: ["Please review the new workspace and run its tests."],
    });
    const go = browser.locator("[data-alma-go]");
    const menu = screen.getByTestId("workbench-more");
    const toggle = async () => {
      await menu.tap();
      await screen.getByTestId("workbench-go-toggle").tap();
    };
    const tool = (name: string) => browser.locator('[data-go-tool="' + name + '"]');
    const more = tool("more");
    const draft = "Keep this unsent draft";
    const editor = browser.locator('[data-chat-composer-body] [contenteditable="true"]').first();
    await browser.setViewport({ width: 1260, height: 814 });
    await browser.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await t3.open(chat);
    await expect(screen.getByText("first fixture turn complete", { exact: false })).toBeVisible({
      timeout: 90_000,
    });
    await expect(go).not.toBeVisible();
    await expect(browser.locator("[data-alma-rail]")).toBeVisible();
    await app.screenshot("original");
    await editor.tap();
    await browser.keyboard.type(draft);
    await toggle();
    await expect(go).toBeVisible();
    await expect(browser.locator("[data-alma-rail]")).not.toBeVisible();
    await expect(tool("details")).toBeVisible();
    await expect(screen.getByText(draft)).toBeVisible();
    await app.screenshot("conversation");
    const reader = tool("reader");
    if (process.env.T3_REQUIRE_ALMA_READER === "1" || (await reader.isVisible())) {
      await reader.tap();
      const frame = browser.locator('iframe[data-ready="true"]');
      await expect(frame).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByText(draft)).toBeVisible();
      await app.screenshot("native-reader");
      await reader.tap();
      await expect(frame).not.toBeVisible();
    }
    await tool("details").tap();
    const details = browser.locator("[data-thread-details-card]");
    await expect(details).toBeVisible();
    await app.screenshot("details");
    await browser.keyboard.press("Escape");
    await expect(details).not.toBeVisible();
    await more.tap();
    await browser.locator("[data-go-pin]").tap();
    await expect(tool("files")).not.toBeVisible();
    await t3.open(chat);
    await expect(screen.getByText(draft)).toBeVisible();
    await more.tap();
    const overflow = (name: string) => browser.locator('[data-go-overflow="' + name + '"]');
    await expect(overflow("files")).toBeVisible();
    await app.screenshot("folded");
    await overflow("details").tap();
    await expect(details).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(details).not.toBeVisible();
    await more.tap();
    await browser.locator("[data-go-pin]").tap();
    await expect(tool("files")).toBeVisible();
    await browser.setViewport({ width: 390, height: 720 });
    await expect(more).toBeVisible();
    await more.tap();
    await expect(overflow("panel")).toBeVisible();
    await app.screenshot("narrow");
    await browser.keyboard.press("Escape");
    await browser.setViewport({ width: 1260, height: 814 });
    await expect(tool("details")).toBeVisible();
    await expect(browser.locator("[data-alma-switch]")).not.toBeVisible();
    await menu.tap();
    await screen.getByTestId("native-terminals-entry").tap();
    await expect(screen.getByTestId("herdr-page")).toBeVisible();
    await app.screenshot("herdr");
    await screen.getByTestId("herdr-back").tap();
    await expect(screen.getByTestId("herdr-page")).not.toBeVisible();
    await expect(screen.getByText(draft)).toBeVisible();
    await browser.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect(browser.locator("html.dark")).toBeVisible();
    await app.screenshot("dark");
    await toggle();
    await expect(browser.locator("[data-alma-rail]")).toBeVisible();
    await menu.tap();
    await screen.getByTestId("workbench-layout-toggle").tap();
    await expect(browser.locator("[data-alma]")).not.toBeVisible();
    await toggle();
    await expect(go).toBeVisible();
    await expect(screen.getByText(draft)).toBeVisible();
    await browser.locator("button[data-alma-send]").tap();
    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await t3.open(chat);
    await expect(tool("details")).toBeVisible();
    await expect(screen.getByText(draft)).toBeVisible();
    await app.open("/settings/appearance");
    await screen.getByTestId("alma-go-layout").tap();
    await t3.open(chat);
    await expect(screen.getByText(draft)).toBeVisible();
    await expect(browser.locator("[data-alma]")).not.toBeVisible();
    await app.screenshot("classic");
  },
);
