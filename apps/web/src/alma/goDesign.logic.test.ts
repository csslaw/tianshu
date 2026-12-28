import { expect, it } from "vite-plus/test";

import source from "../../../../integrations/alma/source.json";
import { commit, design } from "../../../../integrations/alma/workbench.json";
import { stripCapacity, stripWidth } from "./goDesign";

it("fits each tool and the overflow menu at the measured Alma Go breakpoints", () => {
  expect(commit).toBe(source.commit);
  const { tool, "tool-gap": gap } = design.metrics;
  const max = Object.keys(design.icons).length - 1;
  expect(stripCapacity(0)).toBe(0);
  for (let count = 1; count <= max; count++) {
    const width = stripWidth(count)!;
    expect(width).toBeGreaterThanOrEqual((count + 1) * tool + count * gap);
    expect(stripCapacity(width - 0.25)).toBe(count - 1);
    expect(stripCapacity(width)).toBe(count);
  }
});
