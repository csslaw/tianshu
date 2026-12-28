import { expect } from "e2e";
import { test, WEB } from "./t3.ts";

test(
  "Alma Go keeps notes and collaboration rooms reachable from the same sidebar",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("Studio");
    const chat = await t3.thread({
      project,
      title: "Release notes",
      messages: ["Summarize the changes."],
    });
    await browser.setViewport({ width: 1280, height: 820 });
    await browser.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await t3.open(chat);
    const menu = screen.getByTestId("workbench-more");
    await expect(menu).toBeVisible({ timeout: 90_000 });
    await menu.tap();
    await screen.getByTestId("workbench-go-toggle").tap();
    await screen.getByTestId("daily-notes-entry").tap();
    const row = screen.getByRole("treeitem").first();
    await row.tap();
    const note = "Check the release notes";
    await browser.keyboard.type(note);
    await browser.keyboard.press("Enter");
    await expect(screen.getByText(note).first()).toBeVisible();
    await app.screenshot("note");
    await browser.locator("[data-collab-rooms-new]").tap();
    await browser.locator("[data-collab-room-form] input").first().fill("Design review");
    await browser.locator('[data-collab-room-member="0"] input').first().fill("Editor");
    await browser.locator('[data-collab-room-member="1"] input').first().fill("Reviewer");
    await app.screenshot("new-room");
    await browser.locator("[data-collab-room-open]").tap();
    await expect(browser.locator("[data-collab-room-page]")).toBeVisible();
    await browser.locator('[data-collab-room-mention="Reviewer"]').tap();
    await browser.keyboard.type("Review the release notes.");
    const panel = browser.locator("[data-collab-room-panel]");
    if (!(await panel.isVisible())) await browser.locator("[data-collab-room-panel-toggle]").tap();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Multi turn");
    await browser.locator("[data-collab-room-send]").tap();
    await expect(browser.locator('[data-collab-room-message="Reviewer"]')).toBeVisible({
      timeout: 45_000,
    });
    await app.screenshot("room");
    await browser.locator("[data-collab-room-panel-close]").tap();
    await expect(panel).not.toBeVisible();
    await browser.locator("[data-collab-room-panel-toggle]").tap();
    await expect(panel).toBeVisible();
    await app.screenshot("members");
    const archive = async () => {
      await browser.locator("[data-collab-room-more-actions]").tap();
      await browser.locator("[data-collab-room-archive-action]").tap();
      await expect(browser.locator("[data-collab-room-archived-banner]")).toBeVisible();
    };
    await archive();
    await browser.locator("[data-collab-room-archived-banner] button").tap();
    await expect(browser.locator("[data-collab-room-archived-banner]")).not.toBeVisible();
    await archive();
    await screen.getByTestId("daily-notes-entry").tap();
    await expect(screen.getByText(note).first()).toBeVisible();
  },
);
