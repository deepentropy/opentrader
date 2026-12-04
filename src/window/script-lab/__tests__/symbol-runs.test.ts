/**
 * Script Lab's runs over a symbol list (#445): the typed list, the batch figures, the workers' pool, the batch runs in
 * the run history.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { batchSummary, parseSymbols, symbolLimit, type SymbolRow } from "../symbol-runs";
import { LabPool, poolSize } from "../lab-pool";
import { labRuns, recordRun, resetLabRuns } from "../../../data/lab-runs";
import type { BacktestReport } from "../../../backtester/types";

vi.mock("../../oakscript/engine", () => ({ OakEngine: class { dispose() {} } }));
vi.mock("../../../backtester/client", () => ({ BacktestClient: class { dispose() {} }, BacktestFailed: class extends Error {} }));

const metrics = (netProfit: number, netProfitPercent: number, trades: number) => ({
  netProfit,
  netProfitPercent,
  trades,
  percentProfitable: null,
  profitFactor: null,
  maxDrawdown: 0,
  maxDrawdownPercent: 0,
  sharpe: null,
});

describe("symbol list", () => {
  it("reads the typed symbols once each, upper case", () => {
    expect(parseSymbols("aapl, msft\nNASDAQ:NVDA;aapl  spy")).toEqual(["AAPL", "MSFT", "NASDAQ:NVDA", "SPY"]);
    expect(parseSymbols(" , ")).toEqual([]);
  });
  it("runs fewer symbols on an intraday interval", () => {
    expect(symbolLimit("1D")).toBe(100);
    expect(symbolLimit("5")).toBe(30);
  });
  it("sums up the finished runs", () => {
    const rows: SymbolRow[] = [
      { symbol: "A", state: "done", metrics: metrics(100, 0.1, 4) },
      { symbol: "B", state: "done", metrics: metrics(-50, -0.05, 6) },
      { symbol: "C", state: "error", error: "No data" },
      { symbol: "D", state: "waiting" },
    ];
    expect(batchSummary(rows)).toEqual({ done: 2, profitable: 1, avgNetPercent: 0.025, trades: 10 });
    expect(batchSummary([]).avgNetPercent).toBeNull();
  });
});

describe("workers' pool", () => {
  it("leaves two cores, four slots at most", () => {
    expect(poolSize(2)).toBe(1);
    expect(poolSize(4)).toBe(2);
    expect(poolSize(32)).toBe(4);
  });
  it("runs as many jobs as slots, the next ones when a slot is free", async () => {
    const pool = new LabPool(2);
    let running = 0;
    let most = 0;
    const job = () =>
      pool.use(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
      });
    await Promise.all([job(), job(), job(), job(), job()]);
    expect(most).toBe(2);
  });
  it("fails the jobs waiting for a slot once stopped", async () => {
    const pool = new LabPool(1);
    let release!: () => void;
    const first = pool.use(() => new Promise<void>((r) => (release = r)));
    const second = pool.use(async () => "ran");
    pool.dispose();
    await expect(second).rejects.toThrow();
    release();
    await first;
    await expect(pool.use(async () => 1)).rejects.toThrow();
  });
});

describe("batch runs in the history", () => {
  beforeEach(() => resetLabRuns());

  it("keeps a batch run with its batch and fewer equity points", () => {
    const n = 500;
    const report = {
      currency: "USD",
      properties: {},
      trades: [],
      performance: { all: { netProfit: 1, netProfitPercent: 0.01, totalTrades: 1, percentProfitable: 1, profitFactor: null }, maxStrategyDrawDown: 0, maxStrategyDrawDownPercent: 0, sharpeRatio: null },
      equity: Array.from({ length: n }, (_, i) => 1000 + i),
      range: { from: 1000, to: n * 1000 },
    } as unknown as BacktestReport;
    const run = recordRun(
      { studyId: "strategy:x", scriptId: null, name: "X", source: null, inputs: {}, symbol: "MSFT", interval: "1D", pinned: true, barTimes: Array.from({ length: n }, (_, i) => i + 1), batch: { kind: "symbols", id: "b1" } },
      report,
    );
    expect(run.batch).toEqual({ kind: "symbols", id: "b1" });
    expect(run.equity.length).toBeLessThanOrEqual(60);
    expect(labRuns()).toHaveLength(1);
  });
});
