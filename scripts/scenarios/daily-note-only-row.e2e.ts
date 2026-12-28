import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Dragging the only daily note keeps the insertion line on that row",
  WEB,
  async ({ t3, screen, browser, app }) => {
    await t3.project("Notes");
    await t3.open();
    const notes = screen.getByTestId("daily-notes-entry");
    await expect(notes).toBeVisible({ timeout: 60_000 });
    await notes.tap();
    const emptyRow = screen.getByRole("treeitem");
    await expect(emptyRow).toBeVisible({ timeout: 60_000 });
    await emptyRow.tap();
    await expect
      .poll(() =>
        browser.evaluate(() =>
          Boolean(document.querySelector("[data-today-node] [data-today-bullet]")),
        ),
      )
      .toBe(true);
    await browser.keyboard.type("Review the shipping checklist");
    const handle = await browser.evaluate(() => {
      const bullet = document.querySelector("[data-today-node] [data-today-bullet]");
      if (!bullet) throw new Error("The note lost its drag handle.");
      const rect = bullet.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await browser.mouse.move(handle.x, handle.y);
    await browser.mouse.down();
    await browser.mouse.move(handle.x + 36, handle.y + 2);
    const position = () =>
      browser.evaluate(() => {
        const row = document.querySelector("[data-today-node]");
        const line = document.querySelector("[data-today-scroller] .fixed.bg-info");
        if (!row || !line) return -1;
        const rect = line.getBoundingClientRect();
        return Math.abs(rect.top + rect.height / 2 - row.getBoundingClientRect().top);
      });
    await expect.poll(position).toBeGreaterThanOrEqual(0);
    await app.screenshot("drag-line");
    const offset = await position();
    await browser.mouse.up();
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(1);
  },
);
