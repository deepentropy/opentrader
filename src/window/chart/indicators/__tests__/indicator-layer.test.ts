// One study on a chart (indicator-layer.ts) on a stand-in chart (fake-chart.ts), with the library's renderer: what it
// draws for a result (series, scales, primitives), and how it asks a worker for its calculation (one job at a time,
// the changes only, the pause between live updates).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bar } from "oakscriptjs";
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import { MissingSymbolDataError } from "oakscriptjs/script";
import { fakeChart, type FakeSeries } from "../../__tests__/fake-chart";
import type { StudyJob, StudyReply } from "../study-worker-types";

type SentJob = Omit<StudyJob, "id" | "kind">;
/** The study workers of the tests: off unless a test turns them on, their jobs answered by hand. */
const workers = vi.hoisted(() => ({
  on: false,
  jobs: [] as { job: unknown; slot: number | undefined; answer: (reply: unknown) => void }[],
}));

vi.mock("../registry", () => ({ isLibraryEntry: () => workers.on, getIndicatorEntry: () => undefined }));
vi.mock("../study-worker-host", () => ({
  studyWorkersAvailable: () => workers.on,
  calculateInWorker: (job: unknown, slot?: number) => new Promise((resolve) => workers.jobs.push({ job, slot, answer: (reply) => resolve({ reply, slot: 1 }) })),
}));

import { IndicatorLayer } from "../indicator-layer";
import { VOLUME_ENTRY } from "../volume";

const DAY = 86_400;
const T0 = 1_700_000_000;
const bars: Bar[] = Array.from({ length: 30 }, (_, i) => ({ time: T0 + i * DAY, open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 100 + i }));

/** A study of one line: the closes plus its length. */
function study(extra: Partial<IndicatorRegistryEntry> & Record<string, unknown> = {}): IndicatorRegistryEntry & { calls: number } {
  const entry = {
    id: "line",
    group: "standard",
    name: "Line study",
    shortName: "LS",
    category: "Trend",
    overlay: true,
    metadata: { title: "Line study", shortTitle: "LS", overlay: true },
    inputConfig: [{ id: "length", type: "int", title: "Length", defval: 3 }],
    plotConfig: [{ id: "plot0", title: "Value", color: "#2962ff", lineWidth: 1 }],
    defaultInputs: { length: 3 },
    calls: 0,
    calculate(b: Bar[], inputs: Record<string, unknown>) {
      entry.calls++;
      return { metadata: { title: "Line study", shorttitle: "LS", overlay: true }, plots: { plot0: b.map((x) => ({ time: x.time, value: x.close + Number(inputs.length) })) } };
    },
    ...extra,
  };
  return entry as unknown as IndicatorRegistryEntry & { calls: number };
}

/** A layer in pane `paneIndex` of a chart whose series is in pane 0. */
function setup(paneIndex = 0) {
  const { chart, fake } = fakeChart();
  let main: FakeSeries = fake.addSeries({ type: "Candlestick" });
  main.setData(bars as never);
  const layer = new IndicatorLayer(chart, paneIndex, "c1", "line");
  layer.setMainSeries(() => main as never);
  layer.setPricePane(paneIndex === 0, () => ({ price: "right", pane: "right" }));
  const calculated: boolean[] = [];
  layer.setOnCalculated((live) => calculated.push(live));
  /** The study's series: type, pane, scale, points and what is attached to each. */
  const series = () =>
    fake.panes().flatMap((p, i) =>
      p
        .getSeries()
        .filter((s) => s !== main)
        .map((s) => ({
          type: s.type,
          pane: i,
          scale: s.options().priceScaleId,
          points: s.points.length,
          visible: s.options().visible,
          label: s.options().lastValueVisible,
          primitives: [...s.primitives].map((x) => (x as object).constructor.name),
        })),
    );
  let seen = fake.fake.log.length;
  const log = () => {
    const out = fake.fake.log.slice(seen);
    seen = fake.fake.log.length;
    return out;
  };
  return { fake, layer, calculated, series, log, main: () => main, replaceMain: () => (main = fake.addSeries({ type: "Line" })) };
}

/** The jobs sent to the workers since the last call. */
let jobsSeen = 0;
const sent = () => {
  const out = workers.jobs.slice(jobsSeen);
  jobsSeen = workers.jobs.length;
  return out.map((j) => ({ ...j, job: j.job as SentJob }));
};
/** The worker's answer to job `k`, then the window's turn to read it. */
async function answer(k: number, reply: Partial<StudyReply>): Promise<void> {
  workers.jobs[k].answer({ id: k + 1, missing: [], ms: 0, ...reply });
  await Promise.resolve();
  await Promise.resolve();
}
const points = (b: Bar[], add: number) => b.map((x) => ({ time: x.time as number, value: x.close + add }));

afterEach(() => {
  vi.useRealTimers();
  workers.on = false;
  workers.jobs.length = 0;
  jobsSeen = 0;
});

const LINE = { type: "Line", pane: 0, scale: "right", points: 30, visible: true, label: true, primitives: [] as string[] };

describe("IndicatorLayer: drawing a result", () => {
  it("draws a line over the series and gives its values to the legend, the export and the inspector", () => {
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    expect(c.series()).toEqual([LINE]);
    expect(c.log()).toEqual(["add Line#2 pane 0"]);
    // Over the series with the default precision: the series' number format.
    expect(c.fake.panes()[0].getSeries()[1].options()).toMatchObject({ color: "#2962ff", lineWidth: 1, priceLineVisible: false, title: "", priceFormat: c.main().options().priceFormat });
    expect(c.layer.title).toBe("LS");
    expect(c.layer.legendPlots()).toEqual([{ color: "#2962ff", value: 43, index: 0, title: "Value" }]);
    expect(c.layer.legendPlots(T0 + 2 * DAY)).toEqual([{ color: "#2962ff", value: 16, index: 0, title: "Value" }]);
    expect(c.layer.exportPlots().map((p) => [p.title, p.values.size, p.values.get(T0)])).toEqual([["Value", 30, 14]]);
    expect(c.layer.inspectPlots(T0)).toEqual([{ title: "Value", value: 14, color: "#2962ff", shown: true }]);
    expect([c.layer.plotPoints(0)?.length, c.layer.plotPoints(1)]).toEqual([30, null]);
    expect([c.layer.holdsBars(bars), c.layer.holdsBars(bars.slice())]).toEqual([true, false]);
    expect([c.layer.studyError(), c.layer.studyLoading()]).toEqual([null, false]);
    expect(c.layer.firstSeries()).toBe(c.fake.panes()[0].getSeries()[1]);
    expect([c.layer.ownsSeries(c.fake.panes()[0].getSeries()[1] as never), c.layer.ownsSeries(c.main() as never)]).toEqual([true, false]);
  });

  it("keeps its series on a live update and with the same settings, makes them again with other settings", () => {
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    c.log();
    c.layer.render(e, bars, { length: 3 }, true, {}, true);
    expect([c.log(), e.calls]).toEqual([[], 2]);
    c.layer.render(e, bars, { length: 3 });
    expect([c.log(), e.calls]).toEqual([[], 3]);
    c.layer.render(e, bars, { length: 4 });
    expect([c.log(), e.calls]).toEqual([["remove Line#2", "add Line#3 pane 0"], 4]);
    c.layer.render(e, bars, { length: 4 }, true, { plot0: { color: "#ff0000", lineWidth: 3, priceLine: true } });
    expect(c.log()).toEqual(["remove Line#3", "add Line#4 pane 0"]);
    expect(c.fake.panes()[0].getSeries()[1].options()).toMatchObject({ color: "#ff0000", lineWidth: 3, priceLineVisible: true, priceLineColor: "#ff0000" });
    // Drawn again from its last result: no calculation.
    c.layer.redraw();
    expect([c.log(), e.calls]).toEqual([["remove Line#4", "add Line#5 pane 0"], 5]);
    c.layer.clear();
    expect([c.log(), c.series()]).toEqual([["remove Line#5"], []]);
  });

  it("neither draws nor calculates a study that is not shown, until its result is read", () => {
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    c.log();
    c.layer.render(e, bars, { length: 3 }, false, {}, false, false);
    expect([c.log(), e.calls, c.series()]).toEqual([["remove Line#2"], 1, []]);
    expect([c.layer.legendPlots(), c.layer.plotPoints(0)]).toEqual([[], null]);
    const version = c.layer.resultVersion();
    // A study built on it reads it.
    c.layer.ensureResult();
    c.layer.ensureResult();
    expect([e.calls, c.layer.plotPoints(0)?.length, c.log()]).toEqual([2, 30, []]);
    expect(c.layer.resultVersion()).not.toBe(version);
  });

  it("holds the pane of a study that draws nothing with an invisible series", () => {
    const c = setup(1);
    const e = study({ overlay: false, format: { type: "volume" } });
    c.layer.render(e, bars, { length: 3 });
    expect(c.series()).toEqual([{ ...LINE, pane: 1 }]);
    // In a study pane with the default precision: the study's own value format.
    expect(c.fake.panes()[1].getSeries()[0].options().priceFormat).toEqual({ type: "volume", precision: 2, minMove: 0.01 });
    c.log();
    c.layer.render(e, bars, { length: 3 }, false, {}, false, false);
    const holder = { ...LINE, pane: 1, points: 0, visible: false, label: false };
    expect([c.series(), c.log()]).toEqual([[holder], ["remove Line#2", "add Line#3 pane 1"]]);
    // Made again on each update.
    c.layer.render(e, bars, { length: 3 }, false, {}, true, false);
    expect([c.series(), c.log()]).toEqual([[holder], ["remove Line#3", "add Line#4 pane 1"]]);
    // Without bars there is nothing to hold it with: the pane is left empty (the controller closes it).
    c.layer.render(e, [], { length: 3 }, false, {}, false, false);
    expect([c.series(), c.log(), c.fake.panes().length]).toEqual([[], ["remove Line#4"], 2]);
  });

  it("puts the series on the scale the study is given", () => {
    const c = setup(1);
    const e = study({ overlay: false });
    c.layer.render(e, bars, { length: 3 });
    // No scale: a hidden scale of its own, no value label.
    c.layer.setDetachedScale("src:line", false);
    c.layer.redraw();
    expect(c.series()).toEqual([{ ...LINE, pane: 1, scale: "src:line", label: false }]);
    expect(c.fake.panes()[1].priceScale("src:line").options()).toMatchObject({ visible: false, scaleMargins: { top: 0.2, bottom: 0.1 } });
    // A side scale with its axis.
    c.layer.setDetachedScale("left", true);
    c.layer.redraw();
    expect(c.series()).toEqual([{ ...LINE, pane: 1, scale: "left" }]);
    // Back on the pane's scale; "Scale price chart only" does not reach a study pane.
    c.layer.setDetachedScale(null);
    c.layer.setSeriesOnlyScale("right");
    expect(c.series()).toEqual([{ ...LINE, pane: 1 }]);
    expect(c.fake.panes()[1].getSeries()[0].options().autoscaleInfoProvider).toBeUndefined();
    // Over the series in a price pane that is not the first: the series' scale, left out of its autoscale.
    c.layer.setPricePane(true, () => ({ price: "left", pane: "right" }));
    c.layer.redraw();
    expect(c.series()).toEqual([{ ...LINE, pane: 1, scale: "left" }]);
    expect(c.fake.panes()[1].getSeries()[0].options().autoscaleInfoProvider).toBeTypeOf("function");
  });

  it("leaves a study over the series out of its autoscale with Scale price chart only", () => {
    const c = setup();
    c.layer.render(study(), bars, { length: 3 });
    c.log();
    c.layer.setSeriesOnlyScale("right");
    expect(c.log()).toEqual(["remove Line#2", "add Line#3 pane 0"]);
    expect(c.fake.panes()[0].getSeries()[1].options().autoscaleInfoProvider).toBeTypeOf("function");
    // The same again: not drawn again.
    c.layer.setSeriesOnlyScale("right");
    expect(c.log()).toEqual([]);
  });

  it("draws in its new pane after a move, and with the new main series after it is replaced", () => {
    const c = setup(1);
    const e = study({ overlay: false });
    c.layer.render(e, bars, { length: 3 });
    c.log();
    c.layer.setPaneIndex(2);
    c.layer.redraw();
    // The chart has no third pane: the library draws in the last one.
    expect([c.series(), c.log()]).toEqual([[{ ...LINE, pane: 1 }], ["remove Line#2", "close pane 1", "add Line#3 pane 1"]]);
    const main = c.replaceMain();
    c.log();
    c.layer.redraw();
    expect(c.log()).toEqual(["remove Line#3", "close pane 1", "add Line#5 pane 1"]);
    expect(c.main()).toBe(main);
  });

  it("marks the plots of a selected study, through its redraws", () => {
    const c = setup();
    c.layer.render(study(), bars, { length: 3 });
    c.layer.setSelected(() => "#ffffff");
    expect(c.series()).toEqual([{ ...LINE, primitives: ["SelectionMarkers"] }]);
    c.layer.redraw();
    expect(c.series()).toEqual([{ ...LINE, primitives: ["SelectionMarkers"] }]);
    c.layer.setSelected(null);
    expect(c.series()).toEqual([LINE]);
  });

  it("draws each plot type its way: breaks, diamonds, crosses, a plot unchecked in the Style tab", () => {
    const c = setup();
    const gaps = study({
      plotConfig: [{ id: "plot0", title: "Value", color: "#2962ff", style: "linebr" }],
      calculate: (b: Bar[]) => ({ plots: { plot0: points(b, 0).filter((_p, i) => i < 10 || i > 15) } }),
    });
    c.layer.render(gaps, bars, {});
    // Drawn by a primitive on an anchor series.
    expect(c.series()).toEqual([{ ...LINE, points: 24, label: false, primitives: ["PrimitiveSlot"] }]);
    const e = study();
    c.layer.render(e, bars, { length: 3 }, true, { plot0: { plotType: "steplinediamond" } });
    expect(c.series()).toEqual([{ ...LINE, primitives: ["StepDiamondsPrimitive"] }]);
    c.layer.render(e, bars, { length: 3 }, true, { plot0: { plotType: "cross" } });
    expect(c.series()).toEqual([{ ...LINE, label: false, primitives: ["PrimitiveSlot"] }]);
    expect(c.layer.legendPlots()).toEqual([]);
    c.layer.render(e, bars, { length: 3 }, true, { plot0: { visible: false } });
    expect(c.series()).toEqual([]);
    expect([c.layer.legendPlots(), c.layer.exportPlots()]).toEqual([[], []]);
    expect(c.layer.inspectPlots(T0)).toEqual([{ title: "Value", value: 14, color: "#2962ff", shown: false }]);
  });

  it("draws Volume on its own hidden scale, in the Style tab's colours, as wide as the candles on Volume Candles", () => {
    const c = setup();
    c.layer.setVolumeCandles(true);
    c.layer.render(VOLUME_ENTRY, bars, VOLUME_ENTRY.defaultInputs);
    const columns = { ...LINE, type: "Histogram", scale: "volume", label: false };
    expect(c.series()).toEqual([{ ...columns, primitives: ["VolumeColumnsPrimitive"] }]);
    expect(c.fake.panes()[0].priceScale("volume").options()).toMatchObject({ visible: false, scaleMargins: { top: 0.75, bottom: 0 } });
    expect(c.layer.title).toBe("Vol");
    expect(c.layer.legendPlots()).toEqual([{ color: "rgb(38, 166, 154)", value: 129, index: 0, title: "Volume" }]);
    // The plot series draws its columns transparent under the wide ones; the result keeps their colours.
    expect(c.fake.panes()[0].getSeries()[1].points[0]).toEqual({ time: T0, value: 100, paletteIndex: 0, color: "transparent" });
    expect(c.layer.plotPoints(0)?.[0]).toEqual({ time: T0, value: 100, paletteIndex: 0, color: "rgba(38, 166, 154, 0.50)" });
    c.layer.setVolumeCandles(false);
    c.layer.render(VOLUME_ENTRY, bars, VOLUME_ENTRY.defaultInputs, true, { vol: { palette: ["#111111", "#222222"] }, vol_ma: { visible: true } });
    expect(c.series()).toEqual([columns, { ...columns, type: "Line", points: 11 }]);
    expect(c.layer.legendPlots()).toEqual([
      { color: "rgb(17, 17, 17)", value: 129, index: 0, title: "Volume" },
      { color: "#2962ff", value: 119.5, index: 1, title: "Volume MA" },
    ]);
    expect(c.fake.panes()[0].getSeries()[1].points[0]).toEqual({ time: T0, value: 100, paletteIndex: 0, color: "rgba(17, 17, 17, 0.50)" });
    // Pinned to a scale: that one instead of its own.
    c.layer.setDetachedScale("left", true, true);
    c.layer.redraw();
    expect(c.series()).toEqual([{ ...columns, scale: "left", label: true }, { ...columns, type: "Line", points: 11, scale: "left", label: true }]);
  });

  it("attaches the app's own drawings (value labels, profiles) and removes them with the study", () => {
    const c = setup();
    const e = study({
      calculate: (b: Bar[]) => ({ plots: { plot0: points(b, 0) }, fundamentalLabels: { plot0: [{ time: b[0].time, text: "1.2" }] }, vbp: { profiles: [] }, tpo: { profiles: [] } }),
    });
    c.layer.render(e, bars, {});
    expect(c.series()).toEqual([{ ...LINE, primitives: ["FundamentalLabelsPrimitive"] }]);
    expect([...c.main().primitives].map((x) => (x as object).constructor.name)).toEqual(["VbpPrimitive", "TpoPrimitive"]);
    expect(c.layer.tpoBlockAt(1, 1)).toBeNull();
    // On a long history only the bars around the view are drawn, on the series kept.
    c.log();
    c.layer.setDrawWindow({ from: T0 + 5 * DAY, to: T0 + 9 * DAY });
    expect([c.series(), c.log()]).toEqual([[{ ...LINE, points: 5, primitives: ["FundamentalLabelsPrimitive"] }], []]);
    expect(c.main().primitives.size).toBe(2);
    c.layer.clear();
    expect([c.series(), c.main().primitives.size]).toEqual([[], 0]);
  });

  it("shows why a study failed or waits, and draws nothing then", () => {
    const c = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = (err: unknown) => study({ calculate: () => { throw err; } });
    c.layer.render(failing(new Error("boom")), bars, {});
    expect(c.layer.studyError()).toEqual({ kind: "error", title: "Runtime error", message: "boom" });
    expect([c.layer.studyLoading(), c.series(), c.layer.legendPlots(undefined, true)]).toEqual([false, [], []]);
    c.layer.render(failing(Object.assign(new Error("no data"), { studyTitle: "No volume data" })), bars, {});
    expect(c.layer.studyError()).toEqual({ kind: "error", title: "No volume data", message: "no data" });
    c.layer.render(failing(new Error("Invalid symbol XYZ")), bars, {});
    expect(c.layer.studyError()).toEqual({ kind: "invalidSymbol", title: "Invalid symbol", message: "This symbol doesn't exist, please pick another one." });
    expect(warn).toHaveBeenCalledTimes(3);
    // Bars of another symbol still loading: no error, the legend shows the plots without values.
    c.layer.render(failing(new MissingSymbolDataError([{ symbol: "AAPL", timeframe: "1D" }])), bars, {});
    expect([c.layer.studyError(), c.layer.studyLoading()]).toEqual([null, true]);
    expect(c.layer.legendPlots(undefined, true)).toEqual([{ color: "#2962ff", value: NaN, index: 0, title: "Value" }]);
    expect(c.layer.legendPlots()).toEqual([]);
    c.layer.render(study({ calculate: () => ({ plots: {}, pending: true }) }), bars, {});
    expect([c.layer.studyError(), c.layer.studyLoading(), c.series()]).toEqual([null, true, []]);
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it("shows the error of a result the chart refuses, until the next calculation", () => {
    const c = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    const add = c.fake.addSeries.bind(c.fake);
    c.fake.addSeries = () => {
      throw new Error("refused");
    };
    c.layer.render(e, bars, { length: 5 });
    c.fake.addSeries = add;
    expect(c.layer.studyError()).toEqual({ kind: "error", title: "Runtime error", message: "refused" });
    expect(c.series()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    // Drawn again from the same result: the error stays.
    c.layer.redraw();
    expect([c.layer.studyError()?.message, c.series()]).toEqual(["refused", [LINE]]);
    c.layer.render(e, bars, { length: 5 });
    expect([c.layer.studyError(), c.series()]).toEqual([null, [LINE]]);
    warn.mockRestore();
  });
});

describe("IndicatorLayer: asking a worker for the calculation", () => {
  /** A job without the clock of its chart context. */
  const jobOf = (j: SentJob) => ({ ...j, ctx: { ...j.ctx, now: undefined } });

  it("asks once, shows the study loading, and draws the result when it comes", async () => {
    workers.on = true;
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    const first = sent();
    expect(first.length).toBe(1);
    expect(first[0].slot).toBeUndefined();
    expect(jobOf(first[0].job)).toEqual({
      entryId: "line",
      study: "c1|line",
      base: null,
      prev: null,
      barsFrom: 0,
      bars,
      restamp: true,
      inputs: { length: 3 },
      ctx: { heikinAshi: false, realtime: false, lastBarConfirmed: true, lastBarNew: true, chartId: "c1", studyId: "line" },
      accessors: [],
      data: {},
      sources: {},
    });
    // Not calculated in the window.
    expect([e.calls, c.layer.studyLoading(), c.series()]).toEqual([0, true, []]);
    expect(c.layer.legendPlots(undefined, true)).toEqual([{ color: "#2962ff", value: NaN, index: 0, title: "Value" }]);
    // Asked again for the same bars and inputs while it runs: no other job.
    c.layer.render(e, bars, { length: 3 });
    expect(sent()).toEqual([]);
    await answer(0, { result: { plots: { plot0: points(bars, 3) } } });
    expect(c.calculated).toEqual([false]);
    // The chart draws it: the result is at hand.
    c.layer.render(e, bars, { length: 3 });
    expect([sent(), c.layer.studyLoading(), c.series()]).toEqual([[], false, [LINE]]);
    expect(c.layer.legendPlots()).toEqual([{ color: "#2962ff", value: 43, index: 0, title: "Value" }]);
  });

  it("runs one job at a time: the newest request waits, then goes to the same worker with the changes only", async () => {
    workers.on = true;
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    sent();
    c.layer.render(e, bars, { length: 4 });
    c.layer.render(e, bars, { length: 5 });
    expect(sent()).toEqual([]);
    await answer(0, { result: { plots: { plot0: points(bars, 3) } } });
    // The result that came is not the one asked for now: not drawn, the newest request starts.
    expect(c.calculated).toEqual([]);
    const next = sent();
    expect(next.length).toBe(1);
    expect(next[0].slot).toBe(1);
    // The worker holds the bars of job 1 and the window its result.
    expect(next[0].job).toMatchObject({ inputs: { length: 5 }, prev: 1, base: 1, barsFrom: 30, bars: [] });
    await answer(1, { result: { plots: { plot0: points(bars, 5) } } });
    expect(c.calculated).toEqual([false]);
    c.layer.render(e, bars, { length: 5 });
    expect([sent(), c.layer.legendPlots()[0].value]).toEqual([[], 45]);
  });

  it("sends a live update as the bars that changed and takes the result as its changes", async () => {
    workers.on = true;
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    await answer(0, { result: { plots: { plot0: points(bars, 3) } } });
    c.layer.render(e, bars, { length: 3 });
    sent();
    c.log();
    const live = bars.slice();
    live[29] = { ...live[29], close: 50 };
    // The update waits for the job it started.
    expect(c.layer.startLiveJob(e, live, { length: 3 }, {})).toBe(true);
    const job = sent();
    expect(job.length).toBe(1);
    expect(job[0].job).toMatchObject({ prev: 1, base: 1, barsFrom: 29, bars: [live[29]] });
    await answer(1, { base: 1, result: { plots: { plot0: { "\u0000tail": 29, items: [{ time: live[29].time, value: 53 }] } } } });
    expect(c.calculated).toEqual([false, true]);
    c.layer.render(e, live, { length: 3 }, true, {}, true);
    // The series took the new point.
    expect([c.log(), c.fake.fake.updates, sent()]).toEqual([[], 1, []]);
    expect(c.layer.legendPlots()[0].value).toBe(53);
    expect(c.layer.startLiveJob(e, live, { length: 3 }, {})).toBe(false);
    // A newer update: the chart drawn while it runs keeps the result it shows, and an update that comes meanwhile
    // waits for the running job too.
    const newer = live.slice();
    newer[29] = { ...newer[29], close: 51 };
    expect(c.layer.startLiveJob(e, newer, { length: 3 }, {})).toBe(true);
    c.layer.render(e, newer, { length: 3 }, true, {}, true);
    expect([c.log(), c.fake.fake.updates, c.layer.legendPlots()[0].value]).toEqual([[], 1, 53]);
    expect(c.layer.startLiveJob(e, newer, { length: 3 }, {})).toBe(true);
    expect(sent().length).toBe(1);
    await answer(2, { base: 2, result: { plots: { plot0: { "\u0000tail": 29, items: [{ time: newer[29].time, value: 54 }] } } } });
    // Asked again meanwhile: its result is told as one that came on its own.
    expect(c.calculated).toEqual([false, true, false]);
    c.layer.render(e, newer, { length: 3 }, true, {}, true);
    expect([c.fake.fake.updates, c.layer.legendPlots()[0].value, sent()]).toEqual([2, 54, []]);
  });

  it("shows a worker's error, asks again when the job was not calculated, and waits on a pending result", async () => {
    workers.on = true;
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    await answer(0, { error: "bad", errorTitle: "Bad study" });
    c.layer.render(e, bars, { length: 3 });
    expect(c.layer.studyError()).toEqual({ kind: "error", title: "Bad study", message: "bad" });
    expect([c.layer.studyLoading(), c.series(), sent().length]).toEqual([false, [], 1]);
    c.layer.render(e, bars, { length: 4 });
    expect(sent()[0].job).toMatchObject({ prev: 1, base: null, barsFrom: 30 });
    await answer(1, { retry: true });
    // The worker holds nothing of the study any more: everything is sent again.
    c.layer.render(e, bars, { length: 4 });
    expect(sent()[0].job).toMatchObject({ prev: null, base: null, barsFrom: 0, bars });
    expect(c.layer.studyLoading()).toBe(true);
    await answer(2, { pending: true });
    c.layer.render(e, bars, { length: 4 });
    expect([c.calculated, c.layer.studyLoading(), sent()]).toEqual([[false, false, false], true, []]);
  });

  it("reads the data a study asked for and sends it with the next job, on that symbol only", async () => {
    workers.on = true;
    const c = setup();
    const e = study();
    const other = bars.slice(0, 5);
    const reads: string[] = [];
    c.layer.setScriptChart({ tickerid: "AAPL", timeframe: "1D", sessionType: "regular" } as never);
    c.layer.setOtherSymbols({
      key: (symbol: string, timeframe: string) => `${symbol}|${timeframe}`,
      bars: (symbol: string, timeframe: string) => (reads.push(`${symbol}|${timeframe}`), other),
      symbolInfo: () => undefined,
      eventsKey: (symbol: string) => `${symbol}|events`,
      scriptEvents: () => undefined,
      lowerKey: () => "lower",
      lowerBars: () => undefined,
      events: () => undefined,
      fundamentalsKey: (symbol: string) => `${symbol}|fundamentals`,
      fundamentals: () => undefined,
      failed: () => false,
    } as never);
    c.layer.render(e, bars, { length: 3 });
    const first = sent()[0].job;
    expect(first.accessors).toEqual(["bars", "symbolInfo", "lowerBars", "chartEvents", "fundamentals"]);
    expect(first.ctx).toMatchObject({ tickerid: "AAPL", timeframe: "1D", sessionType: "regular" });
    expect([first.data, reads]).toEqual([{}, []]);
    await answer(0, { result: { plots: { plot0: [] } }, missing: [{ kind: "bars", args: ["MSFT", "1D"] }] });
    expect(c.calculated).toEqual([false]);
    // The next calculation reads what the study called and asks again.
    c.layer.render(e, bars, { length: 3 });
    const second = sent()[0].job;
    expect(second).toMatchObject({ prev: 1, barsFrom: 30, data: { 'bars:["MSFT","1D"]': { value: other } } });
    expect([reads, [...c.layer.symbolsUsed()]]).toEqual([["MSFT|1D"], ["MSFT|1D"]]);
    await answer(1, { result: { plots: { plot0: points(bars, 1) } } });
    c.layer.render(e, bars, { length: 3 });
    expect([sent(), c.layer.studyLoading(), c.layer.legendPlots()[0].value]).toEqual([[], false, 41]);
    // Another chart symbol: the study asks again from nothing and shows loading.
    c.layer.setScriptChart({ tickerid: "MSFT", timeframe: "1D", sessionType: "regular" } as never);
    c.layer.render(e, bars, { length: 3 });
    expect(sent()[0].job).toMatchObject({ prev: null, barsFrom: 0, data: {} });
    expect([c.layer.studyLoading(), c.series(), [...c.layer.symbolsUsed()]]).toEqual([true, [], []]);
  });

  it("paces the live updates after a calculation that took time; other bars or inputs do not wait", async () => {
    vi.useFakeTimers();
    workers.on = true;
    const c = setup();
    const e = study();
    c.layer.render(e, bars, { length: 3 });
    await answer(0, { result: { plots: { plot0: points(bars, 3) } }, ms: 100 });
    c.layer.render(e, bars, { length: 3 });
    sent();
    const live = bars.slice();
    live[29] = { ...live[29], close: 50 };
    // Within three times the calculation: the update waits (nothing runs, so the chart does not wait for it).
    expect([c.layer.startLiveJob(e, live, { length: 3 }, {}), sent()]).toEqual([false, []]);
    vi.advanceTimersByTime(299);
    expect(sent()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent().length).toBe(1);
    // A newer update while it runs waits for it, then for the pause.
    const newer = live.slice();
    newer[29] = { ...newer[29], close: 51 };
    expect([c.layer.startLiveJob(e, newer, { length: 3 }, {}), sent()]).toEqual([true, []]);
    await answer(1, { result: { plots: { plot0: points(live, 3) } }, ms: 100 });
    // The result that came is drawn meanwhile.
    expect([c.calculated, sent()]).toEqual([[false, true], []]);
    vi.advanceTimersByTime(300);
    expect(sent().length).toBe(1);
    await answer(2, { result: { plots: { plot0: points(newer, 3) } }, ms: 100 });
    // Other inputs in the pause: asked at once.
    c.layer.render(e, newer, { length: 9 });
    expect(sent().length).toBe(1);
  });
});
