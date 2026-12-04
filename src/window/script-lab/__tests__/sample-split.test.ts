/**
 * Script Lab's in/out-of-sample split (#445): each part's figures read from one run over the whole range.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { defaultSplit, segmentMetrics, splitMetrics } from "../sample-split";
import { recordRun, resetLabRuns } from "../../../data/lab-runs";
import { reviveLab } from "../../shell/tabs";
import type { BacktestReport, Trade } from "../../../backtester/types";

const DAY = 86_400_000;
const times = [1, 2, 3, 4, 5, 6].map((d) => d * DAY);

function trade(entryDay: number, exitDay: number, profit: number, open = false): Trade {
  return {
    direction: "long",
    entryId: "L",
    entry: { time: entryDay * DAY, bar: entryDay - 1, price: 10 },
    exit: { time: exitDay * DAY, bar: exitDay - 1, price: 10 },
    open,
    qty: 1,
    profit,
    profitPercent: 0,
    commission: 0,
    entryCommission: 0,
    runUp: 0,
    runUpPercent: 0,
    drawdown: 0,
    drawdownPercent: 0,
    cumProfit: 0,
    profitPercentOfEquity: 0,
  } as unknown as Trade;
}

function report(): BacktestReport {
  return {
    currency: "USD",
    properties: { initialCapital: 1000 },
    // Entered day 1, closed day 2 (+100); entered day 3, closed day 5 (-50, across the split at day 4); entered day 5,
    // closed day 6 (+30).
    trades: [trade(1, 2, 100), trade(3, 5, -50), trade(5, 6, 30)],
    filledOrders: [],
    performance: { all: { netProfit: 80, netProfitPercent: 0.08, totalTrades: 3, percentProfitable: 2 / 3, profitFactor: 2.6 }, maxStrategyDrawDown: 0, maxStrategyDrawDownPercent: 0, sharpeRatio: null },
    equity: [1000, 1100, 1100, 1060, 1050, 1080],
    buyHold: [],
    range: { from: times[0], to: times[5] },
    elapsedMs: 1,
  } as unknown as BacktestReport;
}

describe("in and out of sample", () => {
  beforeEach(() => resetLabRuns());

  it("counts a trade in the part it was entered in, the percents of each part's starting equity", () => {
    const s = splitMetrics(report(), times, 4 * DAY)!;
    expect(s.at).toBe(4 * DAY);
    expect(s.in).toMatchObject({ netProfit: 50, netProfitPercent: 0.05, trades: 2, percentProfitable: 0.5, profitFactor: 2 });
    // Out of sample starts with the equity at the close of day 3.
    expect(s.out.netProfit).toBe(30);
    expect(s.out.netProfitPercent).toBeCloseTo(30 / 1100);
    expect(s.out.trades).toBe(1);
  });
  it("reads the drawdown on the equity at the part's bar closes", () => {
    const s = splitMetrics(report(), times, 4 * DAY)!;
    expect(s.in.maxDrawdown).toBe(0);
    // Out of sample: from 1100 (its start) down to 1050.
    expect(s.out.maxDrawdown).toBe(50);
    expect(s.out.maxDrawdownPercent).toBeCloseTo(50 / 1100);
  });
  it("has no split when a part has no bar", () => {
    expect(splitMetrics(report(), times, 9 * DAY)).toBeNull();
    expect(segmentMetrics(report(), times, 7 * DAY, 8 * DAY)).toBeNull();
  });
  it("puts a new split after 70 % of the bars, never on the first bar", () => {
    expect(defaultSplit([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(8);
    expect(defaultSplit([1, 2])).toBe(2);
    expect(defaultSplit([1])).toBeNull();
  });
  it("keeps a run's split figures, and the split in its setup", () => {
    const base = { studyId: "strategy:x", scriptId: null, name: "X", source: null, inputs: {}, symbol: "AAPL", interval: "1D", pinned: true, barTimes: times.map((t) => t / 1000) };
    const a = recordRun(base, report(), 1);
    const b = recordRun({ ...base, split: (4 * DAY) / 1000 }, report(), 2);
    expect(a.split).toBeUndefined();
    expect(b.split?.in.netProfit).toBe(50);
    expect(b.id).not.toBe(a.id);
    // Live data is not split.
    expect(recordRun({ ...base, pinned: false, split: (4 * DAY) / 1000 }, report(), 3).split).toBeUndefined();
  });
  it("revives a split inside the pinned range only", () => {
    expect(reviveLab({ range: { from: 1, to: 9 }, split: 5 })).toEqual({ range: { from: 1, to: 9 }, split: 5 });
    expect(reviveLab({ range: { from: 1, to: 9 }, split: 1 })).toEqual({ range: { from: 1, to: 9 } });
    expect(reviveLab({ split: 5 })).toEqual({});
  });
});
