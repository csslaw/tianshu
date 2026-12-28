import { expect } from "e2e";
import { test, WEB } from "./t3.ts";

test(
  "Alma honors chat width for the conversation and its composer",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("Studio");
    const thread = await t3.thread({
      project,
      title: "Reading width",
      messages: ["Review the column width across layouts."],
    });
    const measure = async (label: string) => {
      await t3.open(thread);
      await expect(screen.getByTestId("alma-tools")).toBeVisible({ timeout: 90_000 });
      await expect(screen.getByText("first fixture turn complete", { exact: false })).toBeVisible();
      await app.screenshot(label);
      return browser.evaluate(() => ({
        timeline: document.querySelector("[data-timeline-root]")!.getBoundingClientRect().width,
        composer: document.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect()
          .width,
      }));
    };
    const normal = await measure("comfortable");
    await app.open("/settings/appearance");
    await screen.getByRole("combobox", /Chat width|对话宽度|聊天宽度/).tap();
    await screen.getByRole("option", /^(Full|全宽)$/).tap();
    await expect(browser.locator('html[data-chat-width="full"]')).toBeVisible();
    const full = await measure("full");
    expect(full.composer).toBeGreaterThan(normal.composer);
    expect(full.timeline).toBeGreaterThan(normal.timeline);
  },
);
