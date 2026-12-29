// The studies of one chart (indicator-controller.ts) on a stand-in chart (fake-chart.ts), with the real study layers
// and the library's renderer: where each study is drawn, when it calculates, what its moves give to save.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bar } from "oakscriptjs";
import { fakeChart, type FakeSeries } from "../../__tests__/fake-chart";
import { MAIN_SOURCE_ID } from "../../object-tree-sources";
import type { IndicatorOptions } from "../indicator-options";
import type { IndicatorStyleOverrides } from "../indicator-layer";

/** Each calculation of a study, as `<id>:<length>`. */
const calc = vi.hoisted(() => ({ calls: [] as string[] }));

// Small studies in place of the library's: one line each, the price ones over the series, the others in a pane.
vi.mock("../registry", () => {
  const study = (id: string, overlay: boolean, extra: Record<string, unknown> = {}) => ({
    id,
    group: "standard",
    name: id.toUpperCase(),
    shortName: id.toUpperCase(),
    category: "Trend",
    overlay,
    metadata: { title: id, shortTitle: id.toUpperCase(), overlay },
    inputConfig: [
      { id: "length", type: "int", title: "Length", defval: 3 },
      { id: "src", type: "source", title: "Source", defval: "close" },
    ],
    plotConfig: [{ id: "plot0", title: "Value", color: "#2962ff", lineWidth: 1 }],
    defaultInputs: { length: 3, src: "close" },
    calculate(bars: Bar[], inputs: Record<string, unknown>) {
      calc.calls.push(`${id}:${inputs.length}`);
      return { metadata: { title: id, shorttitle: id, overlay }, plots: { plot0: bars.map((b) => ({ time: b.time, value: b.close + Number(inputs.length) })) } };
    },
    ...extra,
  });
  const entries: Record<string, unknown> = {
    sma: study("sma", true),
    ema: study("ema", true),
    // A level line with its plot: two series.
    rsi: study("rsi", false, { hlineConfig: [{ id: "hline0", price: 50, color: "#787b86", title: "Middle" }] }),
    macd: study("macd", false),
    // Reads the bars in view.
    range: study("range", false, { usesVisibleRange: true }),
  };
  return { getIndicatorEntry: (id: string) => entries[id.replace(/#\d+$/, "")], isLibraryEntry: () => false };
});

import { IndicatorController, type IndicatorHost, type PaneOwner } from "../indicator-controller";

const DAY = 86_400;
const bars: Bar[] = Array.from({ length: 30 }, (_, i) => ({ time: 1_700_000_000 + i * DAY, open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 100 + i }));

type StudySettings = { inputs?: Record<string, unknown>; styles?: IndicatorStyleOverrides; options?: IndicatorOptions; hidden?: boolean };
/** What a chart saves of its studies. */
type Saved = { indicators: string[]; settings: Record<string, StudySettings>; paneOrder: string[]; seriesPane: string | null };

/**
 * A chart with its controller, driven as the chart view drives it: the saved studies, their settings, the pane order
 * and the series' place are given to the controller in the view's order, and the main series is built again in its
 * pane when the controller says the price pane moved.
 */
function setup(saved: Saved = { indicators: [], settings: {}, paneOrder: [], seriesPane: null }) {
  const { chart, fake } = fakeChart();
  let main: FakeSeries = fake.addSeries({ type: "Candlestick" });
  main.setData(bars as never);
  let chartBars = bars;
  const events: string[] = [];
  const host: IndicatorHost = {
    chartId: "c1",
    bars: () => chartBars,
    lastBarOpen: () => false,
    mainSeries: () => main as never,
    scaleIds: () => ({ price: "right", pane: "right" }),
    scaleResolve: (_id, _pane, key) => (key === "new" ? { key: "left", lib: "left" } : { key, lib: key }),
    externalSource: () => null,
    externalSpec: () => null,
    sourceText: () => null,
    mainPaneMoved: () => {
      events.push("mainPaneMoved");
      const pane = ctrl.mainPaneIndex();
      if (main.getPane().paneIndex() !== pane) {
        const old = main.getPane();
        const kept = old.preserveEmptyPane();
        old.setPreserveEmptyPane(true);
        fake.removeSeries(main);
        main = fake.addSeries({ type: "Candlestick" }, {}, pane);
        main.setData(chartBars as never);
        old.setPreserveEmptyPane(kept);
      }
      ctrl.redrawAll();
    },
    seriesChanged: () => events.push("seriesChanged"),
    drawingsData: () => events.push("drawingsData"),
    redrawn: () => events.push("redrawn"),
  };
  const ctrl = new IndicatorController(chart, host);
  let appliedSeriesPane: string | null = null;
  let appliedOrder = "";
  /** The saved state reaches the controller (the view's effects). */
  const apply = () => {
    if (saved.seriesPane !== appliedSeriesPane) {
      appliedSeriesPane = saved.seriesPane;
      ctrl.setSeriesGroup(saved.seriesPane);
      ctrl.setPaneOrder(saved.paneOrder);
    }
    ctrl.seedSettings(saved.settings);
    ctrl.sync(saved.indicators);
    if (saved.paneOrder.join(",") !== appliedOrder) {
      appliedOrder = saved.paneOrder.join(",");
      ctrl.setPaneOrder(saved.paneOrder);
    }
  };
  /** Each pane top to bottom: whose series it holds, in their order (`_series`: the main series). */
  const layout = () => fake.panes().map((p) => p.getSeries().map((s) => (s === main ? MAIN_SOURCE_ID : ctrl.studyOfSeries(s as never) ?? "?")).join(" "));
  /** What happened since the last call: the calculations, the host's events, the chart's log. */
  let seen = { calls: calc.calls.length, events: 0, log: fake.fake.log.length };
  const since = () => {
    const out = { calls: calc.calls.slice(seen.calls), events: events.slice(seen.events), log: fake.fake.log.slice(seen.log) };
    seen = { calls: calc.calls.length, events: events.length, log: fake.fake.log.length };
    return out;
  };
  const view = {
    add(...ids: string[]) {
      saved.indicators = [...saved.indicators, ...ids];
      apply();
    },
    remove(id: string) {
      saved.indicators = saved.indicators.filter((x) => x !== id);
      delete saved.settings[id];
      saved.paneOrder = saved.paneOrder.filter((x) => x !== id);
      apply();
    },
    /** A study's new place: its options and the stacking order are saved, the chart draws it from them. */
    place(id: string, options: IndicatorOptions | null, paneOrder: string[]) {
      if (!options) throw new Error(`${id} cannot move`);
      saved.settings = { ...saved.settings, [id]: { ...saved.settings[id], options } };
      saved.paneOrder = paneOrder;
      apply();
    },
    settings(id: string, s: StudySettings) {
      saved.settings = { ...saved.settings, [id]: { ...saved.settings[id], ...s } };
      apply();
    },
    order(paneOrder: string[]) {
      saved.paneOrder = paneOrder;
      apply();
    },
  };
  apply();
  since();
  return { fake, ctrl, saved, view, layout, since, events, main: () => main, setBars: (b: Bar[]) => (chartBars = b), apply };
}

afterEach(() => {
  vi.useRealTimers();
  calc.calls.length = 0;
});

/** Where a study's options place it. */
const placeOf = (o: IndicatorOptions | null | undefined) => (o ? { ownPane: o.ownPane, paneGroup: o.paneGroup, scale: o.scale } : null);

describe("IndicatorController: adding and removing studies", () => {
  it("draws a price study over the series and another study in a pane of its own", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since()).toEqual({
      calls: ["sma:3", "rsi:3"],
      events: ["seriesChanged", "seriesChanged"],
      log: ["add Line#2 pane 0", "add Line#3 pane 1", "add Line#4 pane 1"],
    });
    expect(c.ctrl.getLegend().map((r) => [r.id, r.title, r.pane, r.hidden, r.inputs])).toEqual([
      ["sma", "SMA", 0, false, "3 close"],
      ["rsi", "RSI", 1, false, "3 close"],
    ]);
    // The newest bar closes at 40.
    expect(c.ctrl.getLegend()[0].plots).toEqual([{ color: "#2962ff", value: 43, index: 0, title: "Value" }]);
    expect([c.ctrl.paneOf("sma"), c.ctrl.paneOf("rsi")]).toEqual([0, 1]);
    expect(c.ctrl.mainScaleIds()).toEqual(["sma"]);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "rsi"]);
    expect(c.ctrl.scaleUses()).toEqual([
      { source: "sma", pane: 0, key: "right" },
      { source: "rsi", pane: 1, key: "right" },
    ]);
    expect([c.ctrl.ownerOfPane(0), c.ctrl.ownerOfPane(1)]).toEqual([null, "rsi"]);
    expect(c.ctrl.studiesInPane(1)).toEqual(["rsi"]);
    expect(c.ctrl.groupOfPane(1)).toBe("rsi");
  });

  it("stacks the panes in list order, closes the pane of a removed study and renumbers the ones below", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    expect(c.layout()).toEqual(["_series sma", "rsi rsi", "macd"]);
    c.since();
    c.view.remove("rsi");
    expect(c.layout()).toEqual(["_series sma", "macd"]);
    // Nothing is calculated or drawn again for the studies that stay.
    expect(c.since()).toEqual({ calls: [], events: [], log: ["remove Line#3", "remove Line#4", "close pane 1"] });
    expect(c.ctrl.paneOf("macd")).toBe(1);
    // Put back in the middle of the list (undo): it opens at the bottom, then moves up to its place.
    c.saved.indicators = ["sma", "rsi", "macd"];
    c.apply();
    expect(c.layout()).toEqual(["_series sma", "rsi rsi", "macd"]);
    expect(c.since()).toEqual({ calls: ["rsi:3"], events: ["seriesChanged"], log: ["add Line#6 pane 2", "add Line#7 pane 2", "swap panes 2 1"] });
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "rsi", "macd"]);
    c.view.remove("sma");
    expect(c.layout()).toEqual(["_series", "rsi rsi", "macd"]);
    expect(c.since().log).toEqual(["remove Line#2"]);
    c.view.remove("rsi");
    c.view.remove("macd");
    expect(c.layout()).toEqual(["_series"]);
    expect(c.since()).toEqual({ calls: [], events: [], log: ["remove Line#6", "remove Line#7", "close pane 1", "remove Line#5", "close pane 1"] });
  });

  it("keeps the pane of a removed study for the studies that share it", () => {
    const c = setup();
    c.view.add("rsi", "macd");
    const join = c.ctrl.paneOptions("macd", 1);
    c.view.place("macd", join, c.ctrl.stackedOrderAfterMove("macd", 1, join!));
    expect(c.layout()).toEqual(["_series", "rsi rsi macd"]);
    c.since();
    c.view.remove("rsi");
    // The study left in the pane is drawn again: it takes the pane's scale.
    expect(c.layout()).toEqual(["_series", "macd"]);
    expect(c.since().calls).toEqual(["macd:3"]);
    expect(c.ctrl.paneOf("macd")).toBe(1);
    expect(c.ctrl.groupOfPane(1)).toBe("rsi");
    expect(c.ctrl.scaleKeyOf("macd")).toBe("right");
  });

  it("gives a pane to an owner that is not a study, renumbered and released like a study's", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    const drawnIn: number[] = [];
    let cleared = 0;
    const owner: PaneOwner = { setPaneIndex: (i) => drawnIn.push(i), clear: () => cleared++, firstSeries: () => null, legendPlots: () => [] };
    expect(c.ctrl.claimPaneFor("cmp", owner)).toBe(3);
    // Asked again: the pane it has.
    expect(c.ctrl.claimPaneFor("cmp", owner)).toBe(3);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "rsi", "macd", "cmp"]);
    expect(c.ctrl.idsInPane(3)).toEqual(["cmp"]);
    expect(c.ctrl.studiesInPane(3)).toEqual([]);
    expect(c.ctrl.getLegend().map((r) => r.id)).toEqual(["sma", "rsi", "macd"]);
    c.view.remove("rsi");
    expect(drawnIn).toEqual([2]);
    expect(c.ctrl.paneOf("macd")).toBe(1);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "macd", "cmp"]);
    c.ctrl.releasePane("cmp");
    expect(cleared).toBe(1);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "macd"]);
  });
});

describe("IndicatorController: settings and calculations", () => {
  it("calculates a study once when its inputs change, and not at all when the same settings come back", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    c.since();
    // The Settings dialog draws its values at once.
    c.ctrl.previewSettings("sma", { length: 5, src: "close" }, {});
    expect(c.since()).toEqual({ calls: ["sma:5"], events: ["seriesChanged"], log: ["remove Line#2", "add Line#5 pane 0"] });
    expect(c.ctrl.getInputs("sma")).toEqual({ length: 5, src: "close" });
    expect(c.ctrl.getStyles("sma")).toEqual({});
    expect(c.ctrl.getLegend()[0].inputs).toBe("5 close");
    expect(c.ctrl.getLegend()[0].plots[0].value).toBe(45);
    // Then saves them: the chart finds them drawn.
    c.view.settings("sma", { inputs: { length: 5, src: "close" }, styles: {} });
    expect(c.since()).toEqual({ calls: [], events: [], log: [] });
    // Settings saved from elsewhere (a menu, an undo) are drawn.
    c.view.settings("sma", { inputs: { length: 7, src: "close" } });
    expect(c.since()).toEqual({ calls: ["sma:7"], events: ["seriesChanged"], log: ["remove Line#5", "add Line#6 pane 0"] });
    c.view.settings("rsi", { styles: { plot0: { color: "#ff0000" } } });
    expect(c.since()).toEqual({ calls: ["rsi:3"], events: ["seriesChanged"], log: ["remove Line#3", "remove Line#4", "add Line#7 pane 1", "add Line#8 pane 1"] });
    expect(c.ctrl.getStyles("rsi")).toEqual({ plot0: { color: "#ff0000" } });
    expect(c.fake.panes()[1].getSeries().map((s) => s.options().color)).toEqual(["#ff0000", "#787b86"]);
    // A study the chart does not have has no settings to read.
    expect([c.ctrl.getInputs("macd"), c.ctrl.getStyles("macd"), c.ctrl.getPlotConfig("macd")]).toEqual([null, null, null]);
  });

  it("calculates the studies built on a study after it", () => {
    const c = setup();
    c.view.add("sma", "rsi", "ema");
    c.since();
    c.view.settings("ema", { inputs: { length: 2, src: "sma$0" } });
    expect(c.since().calls).toEqual(["ema:2"]);
    expect(c.ctrl.childrenOf("sma")).toEqual(["ema"]);
    expect(c.ctrl.descendantsOf("sma")).toEqual(["ema"]);
    expect(c.ctrl.parentsOfStudy("ema")).toEqual(["sma"]);
    expect(c.ctrl.getLegend()[2].inputValues).toEqual({
      length: 2,
      src: "sma$0",
      __sources: { sma$0: { label: "sma$0", study: { id: "sma", inputs: { length: 3, src: "close" }, plot: 0 } } },
    });
    c.view.settings("sma", { inputs: { length: 9, src: "close" } });
    expect(c.since()).toEqual({ calls: ["sma:9", "ema:2"], events: ["seriesChanged", "seriesChanged"], log: ["remove Line#2", "add Line#7 pane 0"] });
  });

  it("keeps the series on a live update and on a recalculation with the same settings", () => {
    const c = setup();
    c.view.add("sma", "rsi", "ema");
    c.view.settings("ema", { inputs: { length: 2, src: "sma$0" } });
    c.since();
    c.ctrl.renderAll(true);
    // The study built on another calculates after it, then in its own turn.
    expect(c.since()).toEqual({ calls: ["sma:3", "ema:2", "rsi:3", "ema:2"], events: [], log: [] });
    c.ctrl.renderAll();
    expect(c.since()).toEqual({ calls: ["sma:3", "ema:2", "rsi:3", "ema:2"], events: ["seriesChanged", "seriesChanged", "seriesChanged", "seriesChanged"], log: [] });
    c.ctrl.renderStudies(["rsi"]);
    expect(c.since()).toEqual({ calls: ["rsi:3"], events: ["seriesChanged"], log: [] });
    // Without workers nothing is awaited: a live update paints at once.
    let painted = 0;
    c.ctrl.whenLiveCalculated(() => painted++);
    expect(painted).toBe(1);
    expect(c.since()).toEqual({ calls: [], events: [], log: [] });
  });

  it("gives back a study's settings as they were before a preview", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    expect(c.ctrl.settingsSnapshot("sma")).toEqual({});
    c.view.settings("sma", { inputs: { length: 4, src: "close" }, styles: { plot0: { lineWidth: 2 } } });
    const snapshot = c.ctrl.settingsSnapshot("sma");
    expect(snapshot).toEqual({ inputs: { length: 4, src: "close" }, styles: { plot0: { lineWidth: 2 } } });
    c.since();
    const options = c.ctrl.getOptions("sma");
    options.precision = "3";
    c.ctrl.previewSettings("sma", { length: 6, src: "close" }, { plot0: { color: "#00ff00" } }, options);
    expect(c.since().calls).toEqual(["sma:6"]);
    expect(c.ctrl.getInputs("sma")).toEqual({ length: 6, src: "close" });
    expect(c.ctrl.getStyles("sma")).toEqual({ plot0: { color: "#00ff00" } });
    expect(c.ctrl.getOptions("sma").precision).toBe("3");
    expect(c.ctrl.getLegend()[0].precision).toBe(3);
    c.ctrl.restoreSettings("sma", snapshot);
    expect(c.since()).toEqual({ calls: ["sma:4"], events: ["seriesChanged"], log: ["remove Line#6", "add Line#7 pane 0"] });
    expect(c.ctrl.getInputs("sma")).toEqual({ length: 4, src: "close" });
    expect(c.ctrl.getStyles("sma")).toEqual({ plot0: { lineWidth: 2 } });
    expect(c.ctrl.getOptions("sma").precision).toBe("Default");
    expect(c.ctrl.settingsSnapshot("sma")).toEqual(snapshot);
  });

  it("stores the scale a study is pinned to without drawing, and draws it on the next redraw", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    c.since();
    expect(c.ctrl.setScaleKey("sma", "left")?.scale).toBe("left");
    expect(c.ctrl.setScaleKey("macd", "left")).toBeNull();
    expect(c.since()).toEqual({ calls: [], events: [], log: [] });
    expect(c.ctrl.scaleKeyOf("sma")).toBe("left");
    expect(c.ctrl.settingsSnapshot("sma").options?.scale).toBe("left");
    c.ctrl.redrawAll();
    // Drawn again from their last results.
    expect(c.since()).toEqual({ calls: [], events: [], log: ["remove Line#2", "add Line#5 pane 0", "remove Line#3", "remove Line#4", "add Line#6 pane 1", "add Line#7 pane 1"] });
    expect(c.fake.panes()[0].getSeries().map((s) => s.options().priceScaleId)).toEqual(["right", "left"]);
  });
});

describe("IndicatorController: hidden studies", () => {
  it("hides and shows a study with its eye: not calculated while hidden, its pane kept", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    c.since();
    expect(c.ctrl.toggleHidden("sma")).toBe(true);
    expect(c.layout()).toEqual(["_series", "rsi rsi"]);
    expect(c.since()).toEqual({ calls: [], events: ["seriesChanged"], log: ["remove Line#2"] });
    expect([c.ctrl.isHidden("sma"), c.ctrl.isDrawn("sma")]).toEqual([true, false]);
    expect(c.ctrl.getLegend()[0]).toMatchObject({ hidden: true, eyeHidden: true, offInterval: false, plots: [] });
    expect(c.ctrl.overlayValuesAt()).toEqual([]);
    expect(c.ctrl.exportColumns().map((x) => x.title)).toEqual(["Value"]);
    expect(c.ctrl.toggleHidden("sma")).toBe(false);
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since()).toEqual({ calls: ["sma:3"], events: ["seriesChanged"], log: ["add Line#5 pane 0"] });
    expect(c.ctrl.overlayValuesAt()).toEqual([43]);
    // A study in its own pane holds the pane with an invisible series.
    expect(c.ctrl.toggleHidden("rsi")).toBe(true);
    expect(c.layout()).toEqual(["_series sma", "rsi"]);
    expect(c.since()).toEqual({ calls: [], events: ["seriesChanged"], log: ["remove Line#3", "remove Line#4", "add Line#6 pane 1"] });
    expect(c.fake.panes()[1].getSeries().map((s) => s.options().visible)).toEqual([false]);
    // A live update calculates the shown studies only.
    c.ctrl.renderAll(true);
    expect(c.since().calls).toEqual(["sma:3"]);
    expect(c.ctrl.toggleHidden("rsi")).toBe(false);
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since().calls).toEqual(["rsi:3"]);
    expect(c.ctrl.toggleHidden("macd")).toBe(false);
  });

  it("takes the saved eye state", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    c.since();
    c.view.settings("rsi", { hidden: true });
    expect(c.layout()).toEqual(["_series sma", "rsi"]);
    expect(c.since().calls).toEqual([]);
    expect(c.ctrl.isHidden("rsi")).toBe(true);
    c.view.settings("rsi", { hidden: false });
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since().calls).toEqual(["rsi:3"]);
    expect(c.ctrl.isHidden("rsi")).toBe(false);
  });

  it("keeps the settings of the studies taken off the chart together, not their eye", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    c.ctrl.previewSettings("sma", { length: 8, src: "close" }, {});
    c.ctrl.toggleHidden("rsi");
    c.since();
    // "Hide indicators".
    c.ctrl.sync([]);
    expect(c.layout()).toEqual(["_series"]);
    expect(c.since().calls).toEqual([]);
    c.ctrl.sync(["sma", "rsi"]);
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since().calls).toEqual(["sma:8", "rsi:3"]);
    expect(c.ctrl.isHidden("rsi")).toBe(false);
  });

  it("stops drawing a study off the intervals of its Visibility tab", () => {
    const c = setup();
    c.view.add("sma", "rsi");
    const options = c.ctrl.getOptions("sma");
    options.visibility.days = { on: false, from: 1, to: 366 };
    c.view.settings("sma", { options });
    c.since();
    c.ctrl.setChartInterval("1D");
    expect(c.layout()).toEqual(["_series", "rsi rsi"]);
    expect(c.since()).toEqual({ calls: [], events: ["seriesChanged"], log: ["remove Line#2"] });
    expect(c.ctrl.isDrawn("sma")).toBe(false);
    expect(c.ctrl.getLegend()[0]).toMatchObject({ hidden: true, eyeHidden: false, offInterval: true });
    c.ctrl.setChartInterval("60");
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since().calls).toEqual(["sma:3"]);
  });
});

describe("IndicatorController: moving a study between panes", () => {
  it("moves a price study to a new pane below the price pane, and back", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.since();
    expect([c.ctrl.canMoveToNewPane("sma"), c.ctrl.canMoveToNewPane("rsi")]).toEqual([true, false]);
    expect([c.ctrl.newPaneOptions("rsi"), c.ctrl.unmergeOptions("rsi")]).toEqual([null, null]);
    const below = c.ctrl.newPaneOptions("sma");
    expect(placeOf(below)).toEqual({ ownPane: true });
    expect(c.ctrl.orderBelowPricePane("sma")).toEqual(["_series", "sma", "rsi", "macd"]);
    c.view.place("sma", below, c.ctrl.orderBelowPricePane("sma"));
    expect(c.layout()).toEqual(["_series", "sma", "rsi rsi", "macd"]);
    // Drawn in a new last pane, which then moves up to its place.
    expect(c.since()).toEqual({ calls: ["sma:3"], events: ["seriesChanged"], log: ["remove Line#2", "add Line#6 pane 3", "swap panes 3 1", "swap panes 3 2"] });
    expect(c.ctrl.paneOf("sma")).toBe(1);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "sma", "rsi", "macd"]);
    expect(c.ctrl.scaleKeyOf("sma")).toBe("right");
    expect(c.ctrl.mainScaleIds()).toEqual([]);
    // Back over the series; not into the pane it is in.
    expect(c.ctrl.paneOptions("sma", 1)).toBeNull();
    const back = c.ctrl.paneOptions("sma", 0);
    expect(placeOf(back)).toEqual({ ownPane: false });
    expect(c.ctrl.stackedOrderAfterMove("sma", 0, back!)).toEqual(["_series", "rsi", "macd"]);
    c.view.place("sma", back, c.ctrl.stackedOrderAfterMove("sma", 0, back!));
    expect(c.layout()).toEqual(["_series sma", "rsi rsi", "macd"]);
    expect(c.since()).toEqual({ calls: ["sma:3"], events: ["seriesChanged"], log: ["remove Line#6", "close pane 1", "add Line#7 pane 0"] });
    expect(c.ctrl.paneOf("sma")).toBe(0);
    expect([c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([1, 2]);
  });

  it("moves a price study to a new pane above the price pane, and back: the price pane moves down, then up", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.since();
    expect(c.ctrl.orderAbovePricePane("sma")).toEqual(["sma", "_series", "rsi", "macd"]);
    c.view.place("sma", c.ctrl.newPaneOptions("sma"), c.ctrl.orderAbovePricePane("sma"));
    expect(c.layout()).toEqual(["sma", "_series", "rsi rsi", "macd"]);
    expect(c.since()).toMatchObject({ calls: ["sma:3"], events: ["seriesChanged", "mainPaneMoved"] });
    expect([c.ctrl.paneOf("sma"), c.ctrl.mainPaneIndex()]).toEqual([0, 1]);
    expect(c.ctrl.stackedOrder()).toEqual(["sma", "_series", "rsi", "macd"]);
    const back = c.ctrl.paneOptions("sma", c.ctrl.mainPaneIndex());
    c.view.place("sma", back, c.ctrl.stackedOrderAfterMove("sma", c.ctrl.mainPaneIndex(), back!));
    expect(c.layout()).toEqual(["_series sma", "rsi rsi", "macd"]);
    expect(c.since()).toMatchObject({ calls: ["sma:3"], events: ["mainPaneMoved", "seriesChanged"] });
    expect(c.ctrl.mainPaneIndex()).toBe(0);
    expect(c.saved.paneOrder).toEqual(["_series", "rsi", "macd"]);
  });

  it("moves a pane study over the series, on a scale of its own, and out to a new pane at the bottom", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.since();
    const over = c.ctrl.paneOptions("rsi", 0);
    expect(placeOf(over)).toEqual({ ownPane: false, paneGroup: "_series" });
    expect(c.ctrl.stackedOrderAfterMove("rsi", 0, over!)).toEqual(["_series", "macd"]);
    c.view.place("rsi", over, c.ctrl.stackedOrderAfterMove("rsi", 0, over!));
    expect(c.layout()).toEqual(["_series sma rsi rsi", "macd"]);
    expect(c.since()).toEqual({ calls: ["rsi:3"], events: ["seriesChanged"], log: ["remove Line#3", "remove Line#4", "close pane 1", "add Line#6 pane 0", "add Line#7 pane 0"] });
    expect([c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([0, 1]);
    expect([c.ctrl.scaleKeyOf("rsi"), c.ctrl.scaleOf("rsi")]).toEqual(["new", "left"]);
    expect(c.fake.panes()[0].getSeries().map((s) => s.options().priceScaleId)).toEqual(["right", "right", "left", "left"]);
    expect(c.ctrl.mainScaleIds()).toEqual(["sma", "rsi"]);
    expect(c.ctrl.canMoveToNewPane("rsi")).toBe(true);
    // Dropped on the time axis.
    const out = c.ctrl.unmergeOptions("rsi");
    expect(placeOf(out)).toEqual({ ownPane: true });
    c.view.place("rsi", out, [...c.ctrl.stackedOrder().filter((x) => x !== "rsi"), "rsi"]);
    expect(c.layout()).toEqual(["_series sma", "macd", "rsi rsi"]);
    expect(c.since()).toEqual({ calls: ["rsi:3"], events: ["seriesChanged"], log: ["remove Line#6", "remove Line#7", "add Line#8 pane 2", "add Line#9 pane 2"] });
    expect([c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([2, 1]);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "macd", "rsi"]);
  });

  it("moves a study into another study's pane, and out again with a pane group of its own", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.since();
    const join = c.ctrl.paneOptions("macd", 1);
    expect(placeOf(join)).toEqual({ ownPane: false, paneGroup: "rsi" });
    expect(c.ctrl.stackedOrderAfterMove("macd", 1, join!)).toEqual(["_series", "rsi", "macd"]);
    c.view.place("macd", join, c.ctrl.stackedOrderAfterMove("macd", 1, join!));
    expect(c.layout()).toEqual(["_series sma", "rsi rsi macd"]);
    expect(c.since()).toEqual({ calls: ["macd:3"], events: ["seriesChanged"], log: ["remove Line#5", "close pane 2", "add Line#6 pane 1"] });
    expect([c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([1, 1]);
    expect(c.ctrl.stackedOrder()).toEqual(["_series", "rsi", "macd"]);
    expect(c.ctrl.idsInPane(1)).toEqual(["rsi", "macd"]);
    expect([c.ctrl.groupOfPane(1), c.ctrl.ownerOfPane(1)]).toEqual(["rsi", "rsi"]);
    // The pane was made for the first study: the other takes a new scale.
    expect([c.ctrl.scaleKeyOf("macd"), c.ctrl.scaleOf("macd")]).toEqual(["new", "left"]);
    expect(c.fake.panes()[1].getSeries().map((s) => s.options().priceScaleId)).toEqual(["right", "right", "left"]);
    // A price study joins the pane too.
    const price = c.ctrl.paneOptions("sma", 1);
    expect(placeOf(price)).toEqual({ ownPane: false, paneGroup: "rsi" });
    c.view.place("sma", price, c.ctrl.stackedOrderAfterMove("sma", 1, price!));
    expect(c.layout()).toEqual(["_series", "rsi rsi macd sma"]);
    expect(c.since()).toEqual({ calls: ["sma:3"], events: ["seriesChanged"], log: ["remove Line#2", "add Line#7 pane 1"] });
    // Out of the shared pane: a group no other study uses.
    const out = c.ctrl.unmergeOptions("macd");
    expect(placeOf(out)).toEqual({ ownPane: false, paneGroup: "macd~own" });
    c.view.place("macd", out, [...c.ctrl.stackedOrder().filter((x) => x !== "macd"), "macd"]);
    expect(c.layout()).toEqual(["_series", "rsi rsi sma", "macd"]);
    expect(c.since().calls).toEqual(["rsi:3", "sma:3", "macd:3"]);
    // Alone in its pane: nothing to leave.
    expect(c.ctrl.unmergeOptions("macd")).toBeNull();
  });

  it("gives a study its default place back when its saved settings are gone", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.view.place("sma", c.ctrl.newPaneOptions("sma"), c.ctrl.orderBelowPricePane("sma"));
    const join = c.ctrl.paneOptions("macd", c.ctrl.paneOf("rsi")!);
    c.view.place("macd", join, c.ctrl.stackedOrderAfterMove("macd", c.ctrl.paneOf("rsi")!, join!));
    expect(c.layout()).toEqual(["_series", "sma", "rsi rsi macd"]);
    c.since();
    // An undo back to before the moves.
    c.saved.settings = {};
    c.saved.paneOrder = [];
    c.apply();
    expect(c.layout()).toEqual(["_series sma", "rsi rsi", "macd"]);
    expect(c.since().calls).toEqual(["sma:3", "rsi:3", "macd:3"]);
    expect([placeOf(c.ctrl.getOptions("sma")), placeOf(c.ctrl.getOptions("macd"))]).toEqual([{ ownPane: false }, { ownPane: false }]);
  });

  it("stacks the panes in the saved order and renumbers them when the price pane moves", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.since();
    // Pane controls: move the RSI pane down.
    expect(c.ctrl.stackedOrderAfterSwap(1, 2)).toEqual(["_series", "macd", "rsi"]);
    c.view.order(c.ctrl.stackedOrderAfterSwap(1, 2));
    expect(c.layout()).toEqual(["_series sma", "macd", "rsi rsi"]);
    expect(c.since()).toEqual({ calls: [], events: [], log: ["swap panes 2 1"] });
    expect([c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([2, 1]);
    // The price pane down: the studies are drawn again with it, none calculates.
    c.view.order(c.ctrl.stackedOrderAfterSwap(0, 1));
    expect(c.layout()).toEqual(["macd", "_series sma", "rsi rsi"]);
    expect(c.since()).toMatchObject({ calls: [], events: ["mainPaneMoved"] });
    expect([c.ctrl.mainPaneIndex(), c.ctrl.paneOf("sma")]).toEqual([1, 1]);
    expect(c.ctrl.stackedOrder()).toEqual(["macd", "_series", "rsi"]);
    // The pane above the price pane closes: every pane moves up.
    c.view.remove("macd");
    expect(c.layout()).toEqual(["_series sma", "rsi rsi"]);
    expect(c.since()).toMatchObject({ calls: [], events: ["mainPaneMoved"] });
    expect([c.ctrl.mainPaneIndex(), c.ctrl.paneOf("sma"), c.ctrl.paneOf("rsi")]).toEqual([0, 0, 1]);
    c.view.add("macd");
    expect(c.layout()).toEqual(["_series sma", "rsi rsi", "macd"]);
    c.since();
    c.ctrl.swapPanes(0, 2);
    expect(c.layout()).toEqual(["macd", "rsi rsi", "_series sma"]);
    expect(c.since()).toMatchObject({ calls: [], events: ["mainPaneMoved"] });
    expect(c.ctrl.mainPaneIndex()).toBe(2);
  });
});

describe("IndicatorController: the main series in a study pane", () => {
  it("drops the series on a study pane: the studies over it stay behind as a pane of their own", () => {
    const c = setup();
    c.view.add("sma", "rsi", "macd");
    c.since();
    expect([c.ctrl.canMergeSeriesTo(0), c.ctrl.canMergeSeriesTo(1), c.ctrl.canMergeSeriesTo(3)]).toEqual([false, true, false]);
    expect([c.ctrl.seriesPaneShared(), c.ctrl.seriesShares()]).toEqual([true, false]);
    expect(c.ctrl.mergeSeriesToPane(0)).toBeNull();
    const move = c.ctrl.mergeSeriesToPane(1);
    expect(move).toEqual({ from: 0, group: "sma", ids: ["sma"] });
    expect(c.layout()).toEqual(["sma", "_series rsi rsi", "macd"]);
    expect(c.since()).toMatchObject({ calls: ["sma:3"], events: ["seriesChanged", "mainPaneMoved"] });
    expect([c.ctrl.mainPaneIndex(), c.ctrl.seriesPaneGroup()]).toEqual([1, "rsi"]);
    expect([c.ctrl.seriesShares(), c.ctrl.seriesSharesPriceScale(), c.ctrl.seriesGroupGone()]).toEqual([true, false, false]);
    // The options the chart saves for the study left behind.
    expect(placeOf(c.ctrl.getOptions("sma"))).toEqual({ ownPane: false, paneGroup: "sma" });
    expect([c.ctrl.paneOf("sma"), c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([0, 1, 2]);
    expect(c.ctrl.stackedOrder()).toEqual(["sma", "rsi", "macd"]);
    // Dropped on the time axis: a new pane at the bottom.
    expect(c.ctrl.unmergeSeriesToNewPane()).toEqual({ from: 1, group: null, ids: [] });
    expect(c.layout()).toEqual(["sma", "rsi rsi", "macd", "_series"]);
    expect(c.since()).toMatchObject({ calls: [], events: ["mainPaneMoved"] });
    expect([c.ctrl.mainPaneIndex(), c.ctrl.seriesPaneGroup()]).toEqual([3, null]);
    expect(c.ctrl.stackedOrder()).toEqual(["sma", "rsi", "macd", "_series"]);
    // Alone in its pane: nothing to leave.
    expect(c.ctrl.unmergeSeriesToNewPane()).toBeNull();
  });

  it("closes the pane the series left empty, and tells when the pane it joined has no study any more", () => {
    const c = setup();
    c.view.add("rsi", "macd");
    c.since();
    expect(c.ctrl.mergeSeriesToPane(1)).toEqual({ from: 0, group: null, ids: [] });
    expect(c.layout()).toEqual(["_series rsi rsi", "macd"]);
    expect(c.since().log).toContain("remove pane 0");
    expect([c.ctrl.mainPaneIndex(), c.ctrl.seriesPaneGroup()]).toEqual([0, "rsi"]);
    expect([c.ctrl.paneOf("rsi"), c.ctrl.paneOf("macd")]).toEqual([0, 1]);
    expect(c.ctrl.stackedOrder()).toEqual(["rsi", "macd"]);
    c.view.remove("rsi");
    expect(c.layout()).toEqual(["_series", "macd"]);
    expect([c.ctrl.seriesGroupGone(), c.ctrl.seriesPaneGroup(), c.ctrl.seriesShares()]).toEqual([true, "rsi", false]);
  });

  it("opens the studies of the series' saved pane group in the series' pane, and takes the series out when the place is gone", () => {
    const c = setup({ indicators: ["sma", "rsi", "macd"], settings: {}, paneOrder: ["macd", "_series"], seriesPane: "rsi" });
    expect(c.layout()).toEqual(["macd", "_series sma rsi rsi"]);
    expect([c.ctrl.mainPaneIndex(), c.ctrl.seriesPaneGroup()]).toEqual([1, "rsi"]);
    expect(c.ctrl.stackedOrder()).toEqual(["macd", "rsi"]);
    // An undo of the move.
    c.saved.seriesPane = null;
    c.apply();
    expect(c.layout()).toEqual(["macd", "_series sma", "rsi rsi"]);
    expect([c.ctrl.mainPaneIndex(), c.ctrl.seriesPaneGroup()]).toEqual([1, null]);
    expect(c.ctrl.stackedOrder()).toEqual(["macd", "_series", "rsi"]);
  });
});

describe("IndicatorController: what a chart saves, and its end", () => {
  it("draws the same panes from what the moves gave to save", () => {
    const c = setup();
    c.view.add("sma", "ema", "rsi", "macd");
    c.view.place("sma", c.ctrl.newPaneOptions("sma"), c.ctrl.orderAbovePricePane("sma"));
    const join = c.ctrl.paneOptions("macd", c.ctrl.paneOf("rsi")!);
    c.view.place("macd", join, c.ctrl.stackedOrderAfterMove("macd", c.ctrl.paneOf("rsi")!, join!));
    c.view.settings("ema", { inputs: { length: 6, src: "close" }, styles: { plot0: { color: "#ff9800" } } });
    c.view.settings("rsi", { hidden: c.ctrl.toggleHidden("rsi") });
    c.view.settings("macd", { options: { ...c.ctrl.getOptions("macd"), scale: "left" } });
    // The hidden study's pane holder was added after the study that joined its pane.
    expect(c.layout()).toEqual(["sma", "_series ema", "macd rsi"]);
    expect(c.saved.paneOrder).toEqual(["sma", "_series", "rsi", "macd"]);
    expect(Object.fromEntries(Object.entries(c.saved.settings).map(([id, s]) => [id, { ...s, options: placeOf(s.options) }]))).toEqual({
      sma: { options: { ownPane: true } },
      macd: { options: { ownPane: false, paneGroup: "rsi", scale: "left" } },
      ema: { inputs: { length: 6, src: "close" }, styles: { plot0: { color: "#ff9800" } }, options: null },
      rsi: { hidden: true, options: null },
    });
    // The saved chart opened again.
    const d = setup(JSON.parse(JSON.stringify(c.saved)));
    // Each study drawn in list order (the chart puts a pane's series in the sources' order after).
    expect(d.layout()).toEqual(["sma", "_series ema", "rsi macd"]);
    expect(d.ctrl.stackedOrder()).toEqual(c.ctrl.stackedOrder());
    expect(d.ctrl.mainPaneIndex()).toBe(1);
    // The rows of a chart come in the order its studies were drawn: a moved study was drawn again.
    expect(c.ctrl.getLegend().map((r) => r.id)).toEqual(["ema", "rsi", "sma", "macd"]);
    expect(d.ctrl.getLegend().map((r) => r.id)).toEqual(["sma", "ema", "rsi", "macd"]);
    const rows = (x: typeof c) => x.ctrl.getLegend().map((r) => [r.id, r.pane, r.hidden, r.inputs, r.plots]).sort();
    expect(rows(d)).toEqual(rows(c));
    for (const id of c.saved.indicators) {
      expect(d.ctrl.settingsSnapshot(id)).toEqual(c.ctrl.settingsSnapshot(id));
      expect(d.ctrl.scaleOf(id)).toBe(c.ctrl.scaleOf(id));
    }
    const scales = (x: typeof c) => x.fake.panes().map((p) => p.getSeries().map((s) => `${s === x.main() ? MAIN_SOURCE_ID : x.ctrl.studyOfSeries(s as never)} ${s.options().priceScaleId}`).sort());
    expect(scales(d)).toEqual(scales(c));
    expect(scales(d)).toEqual([["sma right"], ["_series right", "ema right"], ["macd left", "rsi right"]]);
  });

  it("calculates the studies that read the bars in view once the view settles", () => {
    vi.useFakeTimers();
    const c = setup();
    c.view.add("sma", "range");
    c.since();
    c.fake.fake.timeScale.fireVisibleRange();
    c.fake.fake.timeScale.fireVisibleRange();
    vi.advanceTimersByTime(119);
    expect(c.since().calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(c.since()).toEqual({ calls: ["range:3"], events: ["seriesChanged", "redrawn"], log: [] });
    // The same bars in view: nothing to calculate.
    c.fake.fake.timeScale.fireVisibleRange();
    vi.advanceTimersByTime(120);
    expect(c.since()).toEqual({ calls: [], events: [], log: [] });
    c.fake.timeScale().setVisibleLogicalRange({ from: 2, to: 12 });
    c.fake.fake.timeScale.fireVisibleRange();
    vi.advanceTimersByTime(120);
    expect(c.since()).toEqual({ calls: ["range:3"], events: ["seriesChanged", "redrawn"], log: [] });
  });

  it("removes every study, closes their panes and stops listening when it is destroyed", () => {
    vi.useFakeTimers();
    const c = setup();
    c.view.add("sma", "rsi", "range");
    c.ctrl.setSelected("sma", () => "#ffffff");
    expect(c.fake.fake.timeScale.listeners()).toBe(1);
    expect(c.fake.panes()[0].getSeries()[1].primitives.size).toBe(1);
    c.since();
    // A scroll waiting for its delay.
    c.fake.timeScale().setVisibleLogicalRange({ from: 2, to: 12 });
    c.fake.fake.timeScale.fireVisibleRange();
    c.ctrl.destroy();
    vi.advanceTimersByTime(1000);
    expect(c.layout()).toEqual(["_series"]);
    expect(c.since()).toEqual({ calls: [], events: [], log: ["remove Line#2", "remove Line#3", "remove Line#4", "close pane 1", "remove Line#5", "close pane 1"] });
    expect(c.fake.fake.timeScale.listeners()).toBe(0);
    expect(c.ctrl.getLegend()).toEqual([]);
    expect(c.main().primitives.size).toBe(0);
  });
});
