/**
 * Script Lab's repaint and lookahead check (#445): a script's outputs on history against its outputs bar by bar.
 */
import { describe, expect, it, vi } from "vitest";
import type { BacktestReport } from "../../../backtester/types";
import type { LabRunSetup, LabScript } from "../../../data/script-lab";

type RunBar = { time: number; close: number };
type RunChart = { realtime?: boolean; now?: number };

vi.mock("../../oakscript/engine", () => ({
  OakEngineError: class extends Error {},
  OakEngine: class {
    generation = 0;
    async compile() {
      return {};
    }
    // "repaints": every bar shows the close of the newest bar (a look into the future); "clean": each its own close;
    // "clock": the newest bar shows 1 in real time.
    async run(scriptId: string, bars: RunBar[], _inputs: unknown, chart: RunChart) {
      const last = bars[bars.length - 1];
      const value = (b: RunBar, i: number) =>
        scriptId === "repaints" ? last.close : scriptId === "clock" ? (chart.realtime && i === bars.length - 1 ? 1 : 0) : b.close;
      return { plots: { plot0: bars.map((b, i) => ({ time: b.time, value: value(b, i) })) } };
    }
    dispose() {}
  },
}));
vi.mock("../../../backtester/client", () => ({ BacktestClient: class { dispose() {} }, BacktestFailed: class extends Error {} }));
vi.mock("../../chart/indicators/registry", () => ({
  getIndicatorEntry: () => ({ plotConfig: [{ id: "plot0", title: "Level" }], defaultInputs: {} }),
}));
vi.mock("../../../data/oakscript-store", () => ({ loadScript: (id: string) => ({ id, name: id, source: "" }) }));

const { addFindings, barCloses, diffAt, ordersAt, repaintCheck, repaintHints, resultOutputs, runRepaintCheck, sameValue } = await import("../repaint-check");

const HOUR = 3600;
const bars = Array.from({ length: 30 }, (_, i) => ({ time: 1_700_000_000 + i * HOUR, open: 10 + i, high: 11 + i, low: 9 + i, close: 10 + i, volume: 1 }));
const setup: LabRunSetup = {
  symbol: "AAPL",
  interval: "60",
  session: "RTH",
  chart: { timeframe: "60", tickerid: "AAPL" } as LabRunSetup["chart"],
  heikinAshi: false,
  transformed: false,
  bars: bars as LabRunSetup["bars"],
  range: { from: bars[0].time, to: bars[29].time },
  pinned: true,
};
const script = (id: string, source = ""): LabScript => ({ id: `user:${id}`, name: id, kind: "indicator", inputs: {}, source });

describe("comparing the outputs", () => {
  it("reads plots and shape values by bar, na as null", () => {
    const index = new Map([
      [100, 0],
      [200, 1],
    ]);
    const out = resultOutputs({ plots: { plot0: [{ time: 100, value: 1 }, { time: 200, value: NaN }, { time: 300, value: 5 }] }, outputValues: { shape0: [{ time: 200, value: 1 }] } }, (t) => index.get(t));
    expect([...out.keys()]).toEqual(["plot:plot0", "shape:shape0"]);
    expect([...out.get("plot:plot0")!]).toEqual([
      [0, 1],
      [1, null],
    ]);
  });
  it("takes values equal up to rounding as the same, na only as na", () => {
    expect(sameValue(0.1 + 0.2, 0.3)).toBe(true);
    expect(sameValue(1, 1.001)).toBe(false);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue(null, 0)).toBe(false);
  });
  it("lists the outputs that differ at a bar, and the orders", () => {
    const a = new Map([["plot:p", new Map([[3, 1]])]]);
    const b = new Map([["plot:p", new Map([[3, 2]])]]);
    expect(diffAt(a, b, 3)).toEqual([{ key: "plot:p", history: 1, realtime: 2 }]);
    expect(diffAt(a, a, 3)).toEqual([]);
    const buy = { id: "L", buy: true, filled: false, price: null };
    expect(diffAt(a, a, 3, [buy], [])).toEqual([{ key: "orders", history: [buy], realtime: [] }]);
  });
  it("reads the orders placed and filled at a bar", () => {
    const report = {
      orderLog: [
        { bar: 4, kind: "placed", id: "L", order: "entry", buy: true, price: null },
        { bar: 4, kind: "cancelled", id: "S", order: "entry", buy: false },
        { bar: 5, kind: "placed", id: "X", order: "exit", stop: 9 },
      ],
      filledOrders: [{ bar: 4, id: "S", buy: false, qty: 2, price: 10.5 }],
    } as unknown as BacktestReport;
    expect(ordersAt(report, 4)).toEqual([
      { id: "L", buy: true, filled: false, price: null },
      { id: "S", buy: false, filled: true, qty: 2, price: 10.5 },
    ]);
    expect(ordersAt(report, 5)).toEqual([{ id: "X", buy: undefined, filled: false, price: 9 }]);
  });
  it("counts the bars of each output, keeping the earliest", () => {
    const findings = new Map();
    addFindings(findings, [{ key: "plot:p", history: 1, realtime: 2 }], 500, () => "P");
    addFindings(findings, [{ key: "plot:p", history: 3, realtime: 4 }], 400, () => "P");
    expect(findings.get("plot:p")).toEqual({ key: "plot:p", title: "P", bars: 2, first: { time: 400, history: 3, realtime: 4 } });
  });
  it("closes a bar at the next one's open or one interval after its own", () => {
    const { cut, closeMs } = barCloses([0, 60, 300], [0, 60, 300], 60);
    expect(cut).toEqual([59, 119, 359]);
    expect(closeMs).toEqual([60_000, 120_000, 360_000]);
  });
  it("names the causes the source may have", () => {
    const src = 'const d = request.security("AAPL", "D", close, { lookahead: barmerge.lookahead_on });\nif (barstate.islast) label.new(bar_index, timenow);';
    expect(repaintHints(src)).toHaveLength(4);
    expect(repaintHints("plot(close)")).toEqual([]);
    expect(repaintHints(null)).toEqual([]);
  });
});

describe("a check", () => {
  it("finds a script that shows on history what it could not know bar by bar", async () => {
    await runRepaintCheck(script("repaints"), setup, 10);
    const c = repaintCheck()!;
    expect(c).toMatchObject({ total: 10, done: 10, failed: 0, running: false, from: bars[20].time, to: bars[29].time });
    // The newest bar is the same: it knows all the bars.
    expect(c.findings).toEqual([{ key: "plot:plot0", title: "Level", bars: 9, first: { time: bars[20].time, history: 39, realtime: 30 } }]);
  });
  it("finds nothing on a script that does not repaint", async () => {
    await runRepaintCheck(script("clean"), setup, 10);
    expect(repaintCheck()).toMatchObject({ done: 10, findings: [] });
  });
  it("runs each bar as a real-time bar and gives the hints of the source", async () => {
    await runRepaintCheck(script("clock", "if (barstate.isrealtime) plot(1)"), setup, 5);
    const c = repaintCheck()!;
    expect(c.findings[0]).toMatchObject({ bars: 5, first: { history: 0, realtime: 1 } });
    expect(c.hints).toHaveLength(1);
  });
});
