import { describe, expect, it } from "vitest";
import { migrateTab } from "../tabs";

describe("a pane's saved view read back", () => {
  it("keeps the series and the last bar it was saved with", () => {
    const view = { from: 299, to: 509, last: 499, barSpacing: 5, rightOffset: 10, series: "NYSE:JPM 240 RTH" };
    const pane = (v: unknown) => migrateTab({ id: "t", panes: [{ symbol: "NYSE:JPM", interval: "240", visibleLogicalRange: v }] }).panes[0].visibleLogicalRange;
    expect(pane(view)).toEqual(view);
    // Saved by an earlier version.
    expect(pane({ from: 1, to: 200, rightOffset: 3 })).toEqual({ from: 1, to: 200, rightOffset: 3 });
  });
});
