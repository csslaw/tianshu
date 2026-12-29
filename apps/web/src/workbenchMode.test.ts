import { expect, it } from "vite-plus/test";
import { restoreWorkbenchPreferences } from "./workbenchMode";

it("upgrades an older desktop layout without losing focus mode or overriding an explicit layout choice", () => {
  expect(restoreWorkbenchPreferences({ mode: "focus", resumeMode: "full" }, true)).toMatchObject({
    mode: "focus",
    resumeMode: "full",
    almaGo: true,
  });
  expect(restoreWorkbenchPreferences({ almaGo: false, alma: false }, true)).toMatchObject({
    almaGo: false,
    alma: false,
  });
  expect(restoreWorkbenchPreferences({ almaGo: false, alma: true }, true)).toMatchObject({
    almaGo: false,
    alma: true,
  });
  expect(restoreWorkbenchPreferences({ mode: "custom" }, false)).toMatchObject({ almaGo: false });
});
