/**
 * Script Lab (#444): the pinned test data, the order log rows, the run history and the comparison of two runs.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { barsInRange, loadedRange, pinnedNow, rangeCut } from "../test-range";
import { orderLogRows } from "../order-log";
import { numericDateText } from "../run-format";
import { codeDiff, setupDiff } from "../RunCompare";
import { labRuns, MAX_RUNS, recordRun, resetLabRuns, runSource, sampleEquity, starRun, textHash, type RunSetup } from "../../../data/lab-runs";
import type { BacktestReport } from "../../../backtester/types";
import { reviveLab } from "../../shell/tabs";
import { holdLabBar, inspectedTime, labClick, registerLabProbe, releaseLabBar, type LabProbe } from "../../../data/script-lab";

const bars = [10, 20, 30, 40, 50].map((time) => ({ time }));

describe("test range", () => {
  it("a cut is the same array while its bars and range are, a new one when they change", () => {
    const cut = rangeCut<{ time: number }>();
    const bars = [1, 2, 3, 4].map((time) => ({ time }));
    const r = { from: 2, to: 3 };
    const a = cut(bars, r);
    expect(a.map((b) => b.time)).toEqual([2, 3]);
    expect(cut(bars, { ...r })).toBe(a);
    bars.push({ time: 5 });
    const b = cut(bars, r);
    expect(b).not.toBe(a);
    expect(b).toEqual(a);
    expect(cut(bars, { from: 1, to: 3 }).length).toBe(3);
    expect(cut(bars, undefined)).toBe(bars);
  });

  it("keeps the bars inside the range, both ends included", () => {
    expect(barsInRange(bars, { from: 20, to: 40 }).map((b) => b.time)).toEqual([20, 30, 40]);
    expect(barsInRange(bars, { from: 15, to: 45 }).map((b) => b.time)).toEqual([20, 30, 40]);
  });
  it("gives the same list with no range or a range over every bar", () => {
    expect(barsInRange(bars, undefined)).toBe(bars);
    expect(barsInRange(bars, { from: 0, to: 99 })).toBe(bars);
  });
  it("sets the script's clock at the end of the last bar", () => {
    expect(pinnedNow({ from: 0, to: 1_000 }, "60")).toBe((1_000 + 3_600) * 1000);
    expect(pinnedNow({ from: 0, to: 86_400 }, "1D")).toBe(2 * 86_400 * 1000);
  });
  it("pins the loaded bars up to the last closed one", () => {
    expect(loadedRange(bars, true)).toEqual({ from: 10, to: 40 });
    expect(loadedRange(bars, false)).toEqual({ from: 10, to: 50 });
    expect(loadedRange([{ time: 10 }], true)).toBeNull();
  });
  it("revives a stored Lab state", () => {
    expect(reviveLab({ range: { from: 1, to: 2 } })).toEqual({ range: { from: 1, to: 2 } });
    expect(reviveLab({ range: { from: 3, to: 2 } })).toEqual({});
    expect(reviveLab(null)).toBeUndefined();
  });
});

function report(over: Partial<BacktestReport> = {}): BacktestReport {
  const side = { netProfit: 100, netProfitPercent: 1, totalTrades: 3, percentProfitable: 66.7, profitFactor: 2 };
  return {
    currency: "USD",
    properties: {},
    trades: [],
    filledOrders: [],
    performance: { all: side, maxStrategyDrawDown: 50, maxStrategyDrawDownPercent: 0.5, sharpeRatio: 1.2 },
    equity: [10_000, 10_050, 10_100],
    buyHold: [],
    range: { from: 1_000_000, to: 3_000_000 },
    elapsedMs: 1,
    ...over,
  } as unknown as BacktestReport;
}

describe("order log rows", () => {
  it("merges the events and the fills by bar, events first", () => {
    const rows = orderLogRows(
      report({
        orderLog: [
          { bar: 1, time: 1, kind: "placed", id: "L", order: "entry", price: null },
          { bar: 3, time: 3, kind: "refused", id: "L", order: "entry", reason: "pyramiding" },
        ],
        filledOrders: [{ bar: 1, time: 1, id: "L", comment: "", buy: true, entry: true, price: 10, qty: 1, type: "MARKET" }],
      }),
    );
    expect(rows.map((r) => [r.bar, r.kind])).toEqual([
      [1, "placed"],
      [1, "filled"],
      [3, "refused"],
    ]);
  });
});

const setup = (over: Partial<RunSetup> = {}): RunSetup => ({
  studyId: "strategy:user:s1",
  scriptId: "s1",
  name: "My strategy",
  source: "strategy('x')",
  inputs: { len: 14 },
  symbol: "NASDAQ:AAPL",
  interval: "1D",
  pinned: true,
  barTimes: [1_000, 2_000, 3_000],
  ...over,
});

describe("run history", () => {
  beforeEach(() => resetLabRuns());

  it("keeps a run with its code, figures and equity", () => {
    const run = recordRun(setup(), report(), 1);
    expect(labRuns()).toHaveLength(1);
    expect(run.metrics).toMatchObject({ netProfit: 100, trades: 3, maxDrawdownPercent: 0.5, sharpe: 1.2 });
    expect(run.equity).toEqual([
      { time: 1_000_000, value: 10_000 },
      { time: 2_000_000, value: 10_050 },
      { time: 3_000_000, value: 10_100 },
    ]);
    expect(runSource(run)).toBe("strategy('x')");
  });
  it("keeps the same pinned run once, on top", () => {
    recordRun(setup(), report(), 1);
    recordRun(setup({ inputs: { len: 20 } }), report(), 2);
    recordRun(setup(), report(), 3);
    expect(labRuns().map((r) => [r.inputs.len, r.at])).toEqual([
      [14, 3],
      [20, 2],
    ]);
  });
  it("replaces a live run of the same setup once a minute at most", () => {
    recordRun(setup({ pinned: false }), report(), 0);
    recordRun(setup({ pinned: false }), report({ range: { from: 1_000_000, to: 4_000_000 } }), 30_000);
    expect(labRuns()).toHaveLength(1);
    expect(labRuns()[0].at).toBe(0);
    recordRun(setup({ pinned: false }), report({ range: { from: 1_000_000, to: 4_000_000 } }), 61_000);
    expect(labRuns()).toHaveLength(1);
    expect(labRuns()[0].range.to).toBe(4_000_000);
  });
  it("drops the oldest runs not starred over the limit", () => {
    recordRun(setup({ inputs: { len: -1 } }), report(), 0);
    starRun(labRuns()[0].id, true);
    for (let i = 0; i < MAX_RUNS; i++) recordRun(setup({ inputs: { len: i } }), report(), i + 1);
    expect(labRuns()).toHaveLength(MAX_RUNS);
    expect(labRuns().some((r) => r.inputs.len === -1)).toBe(true);
    expect(labRuns().some((r) => r.inputs.len === 0)).toBe(false);
  });
  it("samples a long equity curve, the last bar kept", () => {
    const eq = Array.from({ length: 1000 }, (_, i) => i);
    const s = sampleEquity(eq, eq, 10);
    expect(s).toHaveLength(10);
    expect(s[0].value).toBe(0);
    expect(s[9].value).toBe(999);
  });
  it("hashes text the same way each time", () => {
    expect(textHash("abc")).toBe(textHash("abc"));
    expect(textHash("abc")).not.toBe(textHash("abd"));
  });
});

describe("run comparison", () => {
  it("lists the lines changed with the lines around them", () => {
    const a = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n");
    const b = ["a", "b", "c", "D", "e", "f", "g", "h"].join("\n");
    expect(codeDiff(a, b, 1).map((l) => [l.kind, l.a, l.b, l.text])).toEqual([
      ["gap", undefined, undefined, ""],
      ["same", 3, 3, "c"],
      ["removed", 4, undefined, "d"],
      ["added", undefined, 4, "D"],
      ["same", 5, 5, "e"],
      ["gap", undefined, undefined, ""],
    ]);
  });
  it("lists the inputs and properties that differ", () => {
    const base = recordRun(setup(), report(), 1);
    const other = { ...base, inputs: { len: 20, __properties: { initialCapital: 5000 } } };
    const rows = setupDiff({ ...base, inputs: { len: 14, __properties: { initialCapital: 1000 } } }, other);
    expect(rows).toEqual([
      ["initialCapital", "1000", "5000"],
      ["len", "14", "20"],
    ]);
  });
});

describe("held bar", () => {
  const probe = {} as LabProbe;
  const tick = () => new Promise<void>((r) => queueMicrotask(r));

  it("a click holds a bar, a click on it lets it go; a row shown on the chart holds it", () => {
    releaseLabBar();
    labClick("c", 100);
    expect(inspectedTime("c")).toEqual({ time: 100, held: true });
    labClick("c", 100);
    expect(inspectedTime("c")).toBeNull();
    holdLabBar("c", 200);
    holdLabBar("c", 200);
    expect(inspectedTime("c")).toEqual({ time: 200, held: true });
  });

  it("is kept when its chart registers again at once, let go when the chart is gone", async () => {
    releaseLabBar();
    const off = registerLabProbe("c", probe);
    holdLabBar("c", 300);
    off();
    const off2 = registerLabProbe("c", { ...probe });
    await tick();
    expect(inspectedTime("c")).toEqual({ time: 300, held: true });
    off2();
    await tick();
    expect(inspectedTime("c")).toBeNull();
  });
});

describe("figure dates", () => {
  it("are written day first, with the time on intraday bars", () => {
    const t = Date.UTC(2003, 8, 10, 14, 5);
    expect(numericDateText(t, false, "UTC")).toBe("10/09/2003");
    expect(numericDateText(t, true, "UTC")).toBe("10/09/2003 14:05");
    expect(numericDateText(t, true, "America/New_York")).toBe("10/09/2003 10:05");
  });
});
