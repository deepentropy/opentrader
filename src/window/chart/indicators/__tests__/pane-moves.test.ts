// The places of a chart's studies as plain data (pane-moves.ts): the pane a study's options give it, the options a
// move gives to save, and the stacking orders. The moves on a chart are in indicator-controller.test.ts.
import { describe, expect, it } from "vitest";
import { defaultIndicatorOptions, type IndicatorOptions } from "../indicator-options";
import {
  newPaneOptionsOf,
  orderAfterMove,
  orderByPane,
  orderNextToPricePane,
  ownGroup,
  ownPaneOptionsOf,
  paneOptionsOf,
  placementOf,
  stackedPanes,
  type PlacedInstance,
} from "../pane-moves";

const over = (): PlacedInstance => ({ paneIndex: 0, overlay: true, group: null });
const stacked = (paneIndex: number, group: string, owner = false): PlacedInstance => ({ paneIndex, overlay: false, group, ...(owner ? { owner: {} } : {}) });
const chart = (studies: Record<string, PlacedInstance>) => new Map(Object.entries(studies));
const options = (patch: Partial<IndicatorOptions> = {}): IndicatorOptions => ({ ...defaultIndicatorOptions(), ...patch });
const placeOf = (o: IndicatorOptions | null) => (o ? { ownPane: o.ownPane, paneGroup: o.paneGroup, scale: o.scale } : null);

describe("placementOf", () => {
  it("draws a price study over the series and another study in the pane of its own id, by default", () => {
    expect(placementOf("sma", true, undefined)).toEqual({ overlay: true, group: null });
    expect(placementOf("rsi", false, undefined)).toEqual({ overlay: false, group: "rsi" });
    expect(placementOf("rsi#2", false, options())).toEqual({ overlay: false, group: "rsi#2" });
  });

  it("follows the options of a moved study", () => {
    // A price study moved to its own pane, a pane study moved over the series, a study that joined another pane.
    expect(placementOf("sma", true, options({ ownPane: true }))).toEqual({ overlay: false, group: "sma" });
    expect(placementOf("rsi", false, options({ paneGroup: "_series" }))).toEqual({ overlay: true, group: null });
    expect(placementOf("sma", true, options({ paneGroup: "rsi" }))).toEqual({ overlay: false, group: "rsi" });
    expect(placementOf("sma", true, options({ ownPane: true, paneGroup: "sma~own" }))).toEqual({ overlay: false, group: "sma~own" });
  });
});

describe("ownGroup", () => {
  it("gives the study's id when no other study uses it, else a group of its own", () => {
    expect(ownGroup(chart({ sma: over(), rsi: stacked(1, "rsi") }), "sma")).toBe("sma");
    // Its own use of the id does not count; asked fresh, the id is left to the pane it leaves.
    expect(ownGroup(chart({ rsi: stacked(1, "rsi") }), "rsi")).toBe("rsi");
    expect(ownGroup(chart({ rsi: stacked(1, "rsi") }), "rsi", true)).toBe("rsi~own");
    const joined = chart({ sma: over(), ema: stacked(1, "sma"), macd: stacked(2, "sma~own") });
    expect(ownGroup(joined, "sma")).toBe("sma~own2");
  });
});

describe("the options a move gives to save", () => {
  it("moves a price study to a new pane: a pane of its own, no pinned scale", () => {
    const studies = chart({ sma: over(), rsi: stacked(1, "rsi") });
    const current = options({ scale: "left", precision: "3" });
    const next = newPaneOptionsOf(studies, "sma", current);
    expect(placeOf(next)).toEqual({ ownPane: true });
    expect(next.precision).toBe("3");
    // The stored options are left as they are.
    expect(current.scale).toBe("left");
    // Its id is still the group of studies that joined its former pane.
    expect(placeOf(newPaneOptionsOf(chart({ sma: over(), ema: stacked(1, "sma") }), "sma", options()))).toEqual({ ownPane: true, paneGroup: "sma~own" });
  });

  it("takes a study out of the pane it shares: a group no other study uses", () => {
    const studies = chart({ rsi: stacked(1, "rsi"), macd: stacked(1, "rsi") });
    expect(placeOf(ownPaneOptionsOf(studies, "macd", options({ paneGroup: "rsi", scale: "left" })))).toEqual({ ownPane: false, paneGroup: "macd~own" });
    expect(placeOf(ownPaneOptionsOf(studies, "rsi", options()))).toEqual({ ownPane: false, paneGroup: "rsi~own" });
  });

  it("moves a study into a pane: the price pane, or the group of the studies in that pane", () => {
    const studies = chart({ sma: stacked(1, "sma"), rsi: stacked(2, "rsi"), cmp: stacked(3, "cmp", true) });
    // Back over the series: a price study needs no group, another study is told to stay there.
    expect(placeOf(paneOptionsOf(studies, 0, 0, true, options({ ownPane: true, scale: "left" })))).toEqual({ ownPane: false });
    expect(placeOf(paneOptionsOf(studies, 0, 0, false, options()))).toEqual({ ownPane: false, paneGroup: "_series" });
    expect(placeOf(paneOptionsOf(studies, 0, 2, true, options({ ownPane: true })))).toEqual({ ownPane: false, paneGroup: "rsi" });
    expect(placeOf(paneOptionsOf(studies, 0, 3, false, options()))).toEqual({ ownPane: false, paneGroup: "cmp" });
    // No study in that pane: nothing to join.
    expect(paneOptionsOf(studies, 0, 4, false, options())).toBeNull();
  });
});

describe("stacking orders", () => {
  const studies = chart({ sma: over(), rsi: stacked(1, "rsi"), macd: stacked(2, "macd"), ema: stacked(2, "macd") });

  it("lists the panes top to bottom, the price pane when the series has its own", () => {
    expect(orderByPane(studies, 0, false, [], (i) => i)).toEqual(["_series", "rsi", "macd", "ema"]);
    // The series shares the RSI pane; a pane about to be taken counts, unless its owner is there already.
    expect(orderByPane(studies, 1, true, [["cmp", 0], ["rsi", 5]], (i) => i)).toEqual(["cmp", "rsi", "macd", "ema"]);
    // Panes 1 and 2 swapped.
    expect(orderByPane(studies, 0, false, [], (i) => (i === 1 ? 2 : i === 2 ? 1 : i))).toEqual(["_series", "macd", "ema", "rsi"]);
  });

  it("places a new pane right below or right above the price pane", () => {
    expect(orderNextToPricePane(studies, 0, false, "sma", false)).toEqual(["_series", "sma", "rsi", "macd", "ema"]);
    expect(orderNextToPricePane(studies, 0, false, "sma", true)).toEqual(["sma", "_series", "rsi", "macd", "ema"]);
    // The price pane at the bottom: below it is the end.
    const low = chart({ sma: { paneIndex: 2, overlay: true, group: null }, rsi: stacked(0, "rsi"), macd: stacked(1, "macd") });
    expect(orderNextToPricePane(low, 2, false, "sma", false)).toEqual(["rsi", "macd", "_series", "sma"]);
    expect(orderNextToPricePane(low, 2, false, "sma", true)).toEqual(["rsi", "macd", "sma", "_series"]);
  });

  it("orders a moved study after what its new pane holds, and leaves it out over the series", () => {
    expect(orderAfterMove(studies, 0, "sma", 1, false)).toEqual(["_series", "rsi", "sma", "macd", "ema"]);
    expect(orderAfterMove(studies, 0, "rsi", 0, true)).toEqual(["_series", "macd", "ema"]);
    // The price pane is listed once: not again when a study of the order is in it.
    expect(orderAfterMove(studies, 0, "rsi", 0, false)).toEqual(["rsi", "macd", "ema"]);
  });

  it("gives one id per pane: the saved order first, then the price pane, the studies in list order, the other owners", () => {
    const all = chart({ sma: over(), rsi: stacked(1, "rsi"), macd: stacked(2, "macd"), ema: stacked(2, "macd"), cmp: stacked(3, "cmp", true) });
    const ids = ["sma", "rsi", "macd", "ema"];
    expect(stackedPanes(all, ids, [], false)).toEqual(["_series", "rsi", "macd", "cmp"]);
    expect(stackedPanes(all, ids, ["cmp", "macd", "_series"], false)).toEqual(["cmp", "macd", "_series", "rsi"]);
    // The first listed of the studies sharing a pane stands for it; a study off the list has no pane to place. The
    // price pane stays on top of a saved order that does not place it.
    expect(stackedPanes(all, ["sma", "ema", "macd"], ["ema"], false)).toEqual(["_series", "ema", "cmp"]);
    // The series shares a study pane: no price pane of its own.
    expect(stackedPanes(all, ids, ["_series"], true)).toEqual(["rsi", "macd", "cmp"]);
  });
});
