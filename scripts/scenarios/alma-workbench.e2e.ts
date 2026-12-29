import { expect } from "e2e";
import { test, WEB } from "./t3.ts";

test(
  "Alma keeps the same Tianshu conversation and draft across layout changes",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("Studio");
    await t3.thread({ project, title: "Release notes", messages: ["Summary"] });
    await t3.thread({ project, title: "Plan the next sprint", messages: ["Schedule"] });
    const chat = await t3.thread({
      project,
      title: "Review the latest changes",
      messages: ["Please review the new workspace and run its tests."],
    });
    await t3.open();
    const row = screen.getByTestId("thread-row-" + chat.threadId);
    await expect(row).toBeVisible({ timeout: 90_000 });
    await expect(screen.getByTestId("alma-tools")).toBeVisible();
    const inbox = screen.getByTestId("alma-inbox");
    await inbox.tap();
    await expect(browser.locator(`[data-inbox-thread="${chat.threadId}"]`)).toBeVisible();
    await inbox.tap();
    await app.screenshot("home");
    await row.tap();
    await expect(screen.getByText("first fixture turn complete", { exact: false })).toBeVisible({
      timeout: 45_000,
    });
    await app.screenshot("conversation");
    const editor = browser.locator('[data-chat-composer-body] [contenteditable="true"]').first();
    await editor.tap();
    await browser.keyboard.type("Keep this unsent draft");
    const reader = screen.getByTestId("alma-reader-toggle");
    const frame = browser.locator('iframe[data-ready="true"]');
    const native = await reader.isVisible();
    if (native || process.env.T3_REQUIRE_ALMA_READER === "1") {
      await expect(reader).toBeVisible();
      await browser.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await reader.tap();
      await expect(frame).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByText("Keep this unsent draft")).toBeVisible();
      await browser.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await expect(browser.locator('iframe[data-scheme="dark"]')).toBeVisible();
      await app.screenshot("reader-dark");
      await reader.tap();
      await expect(frame).not.toBeVisible();
      await browser.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    }
    const more = screen.getByTestId("workbench-more");
    const switcher = screen.getByTestId("workbench-layout-toggle");
    await more.tap();
    await switcher.tap();
    await expect(screen.getByTestId("alma-tools")).not.toBeVisible();
    await expect(screen.getByText("Keep this unsent draft")).toBeVisible();
    await app.screenshot("classic");
    await more.tap();
    await switcher.tap();
    await expect(screen.getByTestId("alma-tools")).toBeVisible();
    await expect(screen.getByText("Keep this unsent draft")).toBeVisible();
    await app.screenshot("restored");
    await expect(browser.locator("[data-alma-switch]")).not.toBeVisible();
    await more.tap();
    await screen.getByTestId("native-terminals-entry").tap();
    await expect(screen.getByTestId("herdr-page")).toBeVisible();
    await screen.getByTestId("herdr-back").tap();
    await expect(screen.getByTestId("herdr-page")).not.toBeVisible();
    await expect(screen.getByText("Keep this unsent draft")).toBeVisible();
    await browser.locator('[data-testid="alma-tools"] [data-thread-panel-toggle]').tap();
    await expect(browser.locator("[data-thread-details-card]")).toBeVisible();
    await app.screenshot("details");
    await browser.keyboard.press("Escape");
    await expect(browser.locator("[data-thread-details-card]")).not.toBeVisible();
    for (const control of ["orchestration", "workflows", "swarm"]) {
      await browser.locator(`[data-composer-${control}]`).first().tap();
      const dialog = screen.getByRole("dialog").first();
      await expect(dialog).toBeVisible();
      await app.screenshot(control);
      await browser.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
    }
    if (native) {
      await reader.tap();
      await expect(frame).toBeVisible({ timeout: 45_000 });
    }
    await browser.locator("button[data-alma-send]").tap();
    await expect(frame).not.toBeVisible();
    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await browser.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect(screen.getByText("Keep this unsent draft")).toBeVisible();
    await app.screenshot("dark");
    await screen.getByTestId("daily-notes-entry").tap();
    await expect(screen.getByRole("treeitem").first()).toBeVisible();
    await app.screenshot("notes");
    if (native) {
      const question = await t3.thread({
        project,
        title: "Choose the interface",
        messages: ["Ask which interface to use."],
        model: "question",
      });
      const preference = screen.getByTestId("prefer-alma-reader");
      await app.open("/settings/appearance");
      await preference.tap();
      await t3.open(chat);
      await expect(frame).toBeVisible({ timeout: 45_000 });
      await t3.open(question);
      await expect(screen.getByText("UI flexibility", { exact: true }).first()).toBeVisible();
      await expect(frame).not.toBeVisible();
      await expect(reader).not.toBeVisible();
      await app.screenshot("question");
      await app.open("/settings/appearance");
      await preference.tap();
      await t3.open(chat);
      await expect(reader).toBeVisible();
      await expect(screen.getByTestId("alma-reader")).not.toBeVisible();
    }
  },
);
