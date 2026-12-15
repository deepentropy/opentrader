import { describe, expect, it } from "vitest";
import type { IChartApi } from "lightweight-charts";
import { paneSizeOf, priceAxisWidth } from "../axis-width";

// The chart library's own errors for a pane or an axis not built yet.
const chart = {
  paneSize: (i: number) => {
    if (i > 0) throw new Error("Value is undefined");
    return { width: 800, height: 400 };
  },
  priceScale: (side: string) => ({
    width: () => {
      if (side === "left") throw new Error("Value is null");
      return 64;
    },
  }),
} as unknown as IChartApi;

describe("chart sizes read before the chart builds them", () => {
  it("a pane past the chart's panes is 0 × 0", () => {
    expect(paneSizeOf(chart, 0)).toEqual({ width: 800, height: 400 });
    expect(paneSizeOf(chart, 2)).toEqual({ width: 0, height: 0 });
  });

  it("an axis not built yet is 0 wide", () => {
    expect(priceAxisWidth(chart, "right")).toBe(64);
    expect(priceAxisWidth(chart, "left")).toBe(0);
  });
});
