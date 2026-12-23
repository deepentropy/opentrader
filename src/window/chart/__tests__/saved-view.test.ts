import { describe, expect, it } from "vitest";
import { restoredView, viewSeries, type SavedView } from "../saved-view";

const daily = viewSeries("NASDAQ:NVDA", "1D", "RTH");
const weekly = viewSeries("NASDAQ:AAPL", "1W", "RTH");
/** The last bar of 5,860 daily, 1,216 weekly and 500 4-hour bars. */
const D = 5859;
const W = 1215;
const H4 = 499;
const show = (saved: SavedView, series: string, last: number, bricks = false) => restoredView(saved, series, 0, last, bricks);

describe("a chart's saved view on the bars that load", () => {
  it("saved at the newest bar, opens at the newest bar of another symbol or interval", () => {
    const h4: SavedView = { from: 299, to: 509, last: H4, rightOffset: 10, series: viewSeries("NYSE:JPM", "240", "RTH") };
    expect(show(h4, weekly, W)).toEqual({ from: W - 200, to: W + 10 });
    const day: SavedView = { from: D - 251, to: D + 1, last: D, rightOffset: 1, series: daily };
    expect(show(day, weekly, W)).toEqual({ from: W - 251, to: W + 1 });
  });

  it("so does one saved by an earlier version, which kept the distance to the last bar only", () => {
    expect(show({ from: 299, to: 509, barSpacing: 5, rightOffset: 10 }, weekly, W)).toEqual({ from: W - 200, to: W + 10 });
  });

  it("saved at the newest bar, follows the bars that came since or that are loaded now", () => {
    const day: SavedView = { from: D - 251, to: D + 1, last: D, series: daily };
    expect(show(day, daily, D + 22)).toEqual({ from: D - 229, to: D + 23 });
    expect(show(day, daily, D)).toEqual({ from: D - 251, to: D + 1 });
  });

  it("scrolled back: the same bars on its own series, the default view on another", () => {
    const back: SavedView = { from: 100, to: 350, last: D, rightOffset: 350 - D, series: daily };
    expect(show(back, daily, D + 3)).toEqual({ from: 100, to: 350 });
    expect(show(back, weekly, W)).toBeNull();
    // An earlier version did not say which series: as it was.
    expect(show({ from: 100, to: 350, rightOffset: 350 - D }, daily, D)).toEqual({ from: 100, to: 350 });
    expect(show({ from: 100, to: 350 }, daily, D)).toEqual({ from: 100, to: 350 });
  });

  it("price-based types follow their last item, scrolled back too", () => {
    expect(show({ from: 100, to: 350, last: 400, series: daily }, daily, 420, true)).toEqual({ from: 120, to: 370 });
  });

  it("the default view for a collapsed view, one with too few bars in it, or no bars", () => {
    expect(show({ from: D - 1, to: D, last: D, series: daily }, daily, D)).toBeNull();
    expect(show({ from: 5000, to: 5250, last: D, series: daily }, daily, 300)).toBeNull();
    expect(restoredView({ from: 0, to: 100, last: 90, series: daily }, daily, null, null, false)).toBeNull();
    expect(restoredView(undefined, daily, 0, D, false)).toBeNull();
  });
});
