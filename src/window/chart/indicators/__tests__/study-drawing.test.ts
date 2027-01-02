// The drawing half of a study (study-drawing.ts) on a stand-in chart: a result handed to `draw` becomes chart objects,
// and nothing is calculated on the way.
import { describe, expect, it, vi } from "vitest";
import { LineStyle } from "lightweight-charts";
import type { Bar } from "oakscriptjs";
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import { fakeChart } from "../../__tests__/fake-chart";

vi.mock("../registry", () => ({ isLibraryEntry: () => false, getIndicatorEntry: () => undefined }));

import { StudyDrawing, plotPaletteOverride, plotShown, type PlotLineStyle, type StudyFrame } from "../study-drawing";

const DAY = 86_400;
const T0 = 1_700_000_000;
const bars: Bar[] = Array.from({ length: 20 }, (_, i) => ({ time: T0 + i * DAY, open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 100 + i }));

/** A study of one line that must never be calculated here. */
const entry = {
  id: "line",
  name: "Line study",
  overlay: true,
  metadata: { title: "Line study", overlay: true },
  inputConfig: [],
  plotConfig: [{ id: "plot0", title: "Value", color: "#2962ff", lineWidth: 1 }],
  defaultInputs: {},
  calculate: () => {
    throw new Error("the drawing calculated");
  },
} as unknown as IndicatorRegistryEntry;

const result = { plots: { plot0: bars.map((b) => ({ time: b.time, value: b.close })) } };

function frameOf(over: Partial<StudyFrame> = {}): StudyFrame {
  return { entry, result, shown: true, bars, inputs: {}, styles: {}, plotDefs: () => entry.plotConfig, ...over };
}

/** A drawing in pane `paneIndex` of a chart whose series is in pane 0. */
function setup(paneIndex = 0) {
  const { chart, fake } = fakeChart();
  const main = fake.addSeries({ type: "Candlestick" });
  main.setData(bars as never);
  const drawing = new StudyDrawing(chart, paneIndex);
  drawing.setMainSeries(() => main as never);
  drawing.setPricePane(paneIndex === 0, () => ({ price: "right", pane: "right" }));
  const series = () => fake.panes().map((p) => p.getSeries().filter((s) => s !== main).map((s) => `${s.type}:${s.points.length}:${s.options().visible}`));
  return { fake, drawing, series };
}

describe("StudyDrawing", () => {
  it("draws the result it is handed, and takes the next one on the same series", () => {
    const c = setup();
    expect(c.drawing.draw(frameOf())).toBeNull();
    expect(c.series()).toEqual([["Line:20:true"]]);
    const first = c.drawing.firstSeries();
    const more = { plots: { plot0: result.plots.plot0.slice(0, 12) } };
    expect(c.drawing.draw(frameOf({ result: more }), true)).toBeNull();
    expect([c.series(), c.drawing.firstSeries() === first]).toEqual([[["Line:12:true"]], true]);
    c.drawing.clear();
    expect(c.series()).toEqual([[]]);
  });

  it("draws the line style of the Style tab, else the script's", () => {
    const chart = setup();
    const entry = { ...frameOf().entry!, plotConfig: [{ ...frameOf().entry!.plotConfig[0], linestyle: "dashed" }] } as IndicatorRegistryEntry;
    const drawLineStyle = (lineStyle?: PlotLineStyle) => {
      chart.drawing.draw(frameOf({ entry, plotDefs: () => entry.plotConfig, styles: { plot0: { lineStyle } } }), true);
      return (chart.drawing.firstSeries()!.options() as { lineStyle: LineStyle }).lineStyle;
    };

    expect([drawLineStyle(), drawLineStyle("dotted"), drawLineStyle("solid")]).toEqual([LineStyle.Dashed, LineStyle.Dotted, LineStyle.Solid]);
  });

  it("holds the pane of a study that draws nothing, and nothing in the price pane", () => {
    const own = setup(1);
    expect(own.drawing.draw(frameOf({ shown: false }))).toBeNull();
    expect(own.series()).toEqual([[], ["Line:0:false"]]);
    const over = setup();
    over.drawing.draw(frameOf({ result: null }));
    expect(over.series()).toEqual([[]]);
  });

  it("gives the error of a result the chart refuses and leaves nothing of it drawn", () => {
    const c = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    c.fake.addSeries = () => {
      throw new Error("refused");
    };
    expect(c.drawing.draw(frameOf())).toEqual({ kind: "error", title: "Runtime error", message: "refused" });
    expect(c.series()).toEqual([[]]);
    warn.mockRestore();
  });

  it("tells whether a draw window or the series-only scale changed", () => {
    const c = setup();
    const win = { from: 0, to: 10 };
    expect([c.drawing.setDrawWindow(win as never), c.drawing.setDrawWindow(win as never), c.drawing.setDrawWindow(null)]).toEqual([true, false, true]);
    expect([c.drawing.setSeriesOnlyScale("right"), c.drawing.setSeriesOnlyScale("right"), c.drawing.setSeriesOnlyScale(null)]).toEqual([true, false, true]);
  });
});

describe("the Style tab rules of a plot", () => {
  it("shows a plot by its check box, else by its default", () => {
    expect([plotShown({}, undefined), plotShown({ defaultVisible: false }, undefined), plotShown({ display: "none" }, undefined), plotShown({ defaultVisible: false }, { visible: true })]).toEqual([true, false, false, true]);
  });

  it("maps the colours of a plain palette that were changed", () => {
    const def = { id: "p", palette: ["#111111", "#222222"] } as never;
    expect([plotPaletteOverride(def, { palette: ["#111111", "#333333"] }), plotPaletteOverride(def, { palette: ["#111111"] }), plotPaletteOverride(def, undefined)]).toEqual([{ "#222222": "#333333" }, undefined, undefined]);
  });
});
