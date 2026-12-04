/**
 * Script Lab's optimisation (#445): the inputs' ranges, the combinations, the ranking and the runs kept.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InputConfig } from "oakscriptjs";
import type { LabRunSetup, LabStrategy } from "../../../data/script-lab";
import type { LabRunMetrics } from "../../../data/lab-runs";

vi.mock("../../oakscript/engine", () => ({ OakEngine: class { dispose() {} }, OakEngineError: class extends Error {} }));
vi.mock("../../../backtester/client", () => ({ BacktestClient: class { dispose() {} }, BacktestFailed: class extends Error {} }));
// The strategy's net profit: fast * 10 - slow, a loss when "fail" is on.
vi.mock("../../chart/indicators/strategy-entries", () => ({
  getStrategyEntry: () => ({
    inputConfig: [
      { id: "fast", type: "int", defval: 10, step: 5 },
      { id: "slow", type: "int", defval: 30 },
      { id: "mode", type: "string", defval: "a", options: ["a", "b"] },
      { id: "colour", type: "color", defval: "#fff" },
    ],
  }),
  runStrategyOnce: async (_id: string, _e: unknown, bars: { time: number }[], inputs: Record<string, number>) => {
    const net = inputs.fast * 10 - inputs.slow;
    return {
      report: {
        currency: "USD",
        properties: { initialCapital: 1000 },
        trades: [],
        filledOrders: [],
        performance: { all: { netProfit: net, netProfitPercent: net / 1000, totalTrades: 3, percentProfitable: 0.5, profitFactor: 1.2 }, maxStrategyDrawDown: 5, maxStrategyDrawDownPercent: 0.005, sharpeRatio: null },
        equity: bars.map(() => 1000),
        buyHold: [],
        range: { from: bars[0].time * 1000, to: bars[bars.length - 1].time * 1000 },
        elapsedMs: 1,
      },
    };
  },
}));

const { combinationCount, combinations, optimisation, paramRange, rangeCount, rangeValues, rankRows, runOptimisation, score, strategyRanges } = await import("../optimisation");
const { labRuns, resetLabRuns } = await import("../../../data/lab-runs");

const m = (netProfit: number, extra: Partial<LabRunMetrics> = {}): LabRunMetrics => ({
  netProfit,
  netProfitPercent: netProfit / 1000,
  trades: 1,
  percentProfitable: null,
  profitFactor: null,
  maxDrawdown: 0,
  maxDrawdownPercent: 0,
  sharpe: null,
  ...extra,
});

describe("ranges", () => {
  it("varies numbers from the chart's value, checkboxes and lists; not the other inputs", () => {
    expect(paramRange({ id: "n", type: "int", defval: 10 } as InputConfig, 14)).toMatchObject({ kind: "number", int: true, from: 14, to: 18, step: 1, on: false });
    expect(paramRange({ id: "n", type: "int", defval: 10, max: 12 } as InputConfig, 10)).toMatchObject({ from: 10, to: 12 });
    expect(paramRange({ id: "b", type: "bool", defval: false } as InputConfig, true)).toMatchObject({ kind: "list", values: [false, true] });
    expect(paramRange({ id: "s", type: "string", defval: "x", options: ["x", "y"] } as InputConfig, "x")).toMatchObject({ kind: "list", values: ["x", "y"] });
    expect(paramRange({ id: "c", type: "color", defval: "#fff" } as InputConfig, "#fff")).toBeNull();
  });
  it("makes the values of a range, rounded to its step", () => {
    const r = { id: "f", title: "f", on: true, kind: "number" as const, int: false, from: 0.1, to: 0.5, step: 0.2 };
    expect(rangeValues(r)).toEqual([0.1, 0.3, 0.5]);
    expect(rangeCount({ ...r, step: 0 })).toBe(0);
    expect(rangeCount({ ...r, to: 0 })).toBe(0);
  });
  it("counts and lists the combinations of the varied inputs only", () => {
    const a = { id: "a", title: "a", on: true, kind: "number" as const, int: true, from: 1, to: 3, step: 1 };
    const b = { id: "b", title: "b", on: true, kind: "list" as const, values: [false, true] };
    const c = { ...a, id: "c", on: false };
    expect(combinationCount([a, b, c])).toBe(6);
    expect(combinations([a, b, c])).toContainEqual({ a: 2, b: true });
    expect(combinationCount([{ ...a, to: 1e9 }])).toBe(1e9);
  });
});

describe("ranking", () => {
  it("ranks best first, a drawdown counting negative, the runs without a score last", () => {
    expect(score(m(5, { maxDrawdownPercent: 0.1 }), "maxDrawdownPercent")).toBe(-0.1);
    expect(score(m(5), "profitFactor")).toBeNull();
    const rows = [
      { values: { a: 1 }, state: "done" as const, metrics: m(10) },
      { values: { a: 2 }, state: "error" as const },
      { values: { a: 3 }, state: "done" as const, metrics: m(30) },
    ];
    expect(rankRows(rows, "netProfit", false).map((r) => r.values.a)).toEqual([3, 1, 2]);
  });
  it("ranks on the in-sample part when the data is split", () => {
    const rows = [
      { values: { a: 1 }, state: "done" as const, metrics: m(50), split: { at: 0, in: m(1), out: m(49) } },
      { values: { a: 2 }, state: "done" as const, metrics: m(20), split: { at: 0, in: m(15), out: m(5) } },
    ];
    expect(rankRows(rows, "netProfit", true).map((r) => r.values.a)).toEqual([2, 1]);
  });
});

describe("a run", () => {
  beforeEach(() => resetLabRuns());

  it("runs each combination, ranks them and keeps the best in the runs", async () => {
    const strategy: LabStrategy = { id: "strategy:user:x", name: "X", inputs: { fast: 10, slow: 30, mode: "a" }, report: null };
    const ranges = strategyRanges(strategy);
    expect(ranges.map((r) => r.id)).toEqual(["fast", "slow", "mode"]);
    const fast = { ...ranges[0], on: true };
    const slow = { ...ranges[1], on: true };
    const bars = Array.from({ length: 5 }, (_, i) => ({ time: 86_400 * (i + 1), open: 1, high: 1, low: 1, close: 1, volume: 0 }));
    const setup: LabRunSetup = {
      symbol: "AAPL",
      interval: "1D",
      session: "RTH",
      chart: {} as LabRunSetup["chart"],
      heikinAshi: false,
      transformed: false,
      bars: bars as LabRunSetup["bars"],
      range: { from: bars[0].time, to: bars[4].time },
      pinned: true,
    };
    await runOptimisation(strategy, setup, [fast, slow, ranges[2]], "netProfit");
    const o = optimisation()!;
    // fast 10..30 step 5 (5 values) x slow 30..34 (5 values).
    expect(o.rows).toHaveLength(25);
    expect(o.rows.every((r) => r.state === "done")).toBe(true);
    expect(rankRows(o.rows, "netProfit", false)[0].values).toEqual({ fast: 30, slow: 30 });
    const kept = labRuns();
    expect(kept).toHaveLength(10);
    expect(kept[0].inputs).toMatchObject({ fast: 30, slow: 30, mode: "a" });
    expect(kept[0].batch?.kind).toBe("optimisation");
  });
});
