/*
 * A line plot's row of the Style tab: its palette entries, the line width it starts with and the plot types with a
 * line style.
 */
import { describe, expect, it } from "vitest";
import type { PlotConfig } from "lightweight-charts-indicators";
import { hasLineStyle, paletteOf, seedWidth } from "../style-rows";

const plot = (over: Record<string, unknown> = {}) => ({ id: "p", title: "Plot", color: "#2962ff", ...over }) as unknown as PlotConfig;

describe("Style tab plot rows", () => {
  it("a plot coloured per point lists its palette: named entries, or colours named by their index", () => {
    expect(paletteOf(plot())).toBeUndefined();
    expect(paletteOf(plot({ palette: ["#26a69a", "#ef5350"] }))).toEqual([
      { name: "Color 0", color: "#26a69a" },
      { name: "Color 1", color: "#ef5350" },
    ]);
    expect(paletteOf(plot({ palette: [{ name: "Growing", color: "#26a69a" }, "#ef5350"] }))).toEqual([
      { name: "Growing", color: "#26a69a" },
      { name: "Color 1", color: "#ef5350" },
    ]);
  });

  it("a row starts with the plot's line width when the renderer draws it (1 to 4), else 1", () => {
    expect([1, 2, 4].map(seedWidth)).toEqual([1, 2, 4]);
    expect([undefined, 0, 0.5, 5].map(seedWidth)).toEqual([1, 1, 1, 1]);
  });

  it("only a plot type drawn with a continuous line has a line style", () => {
    expect(["line", "linebr", "stepline", "steplinediamond", "area"].every(hasLineStyle)).toBe(true);
    expect(["histogram", "columns", "cross", "circles"].some(hasLineStyle)).toBe(false);
  });
});
