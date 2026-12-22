/**
 * The bars Script Lab's symbol list runs on: the Lab chart's own for its symbol, loaded for any other one, also the same
 * ticker on another exchange.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rangeBars = vi.fn(async (symbol: string) => [{ time: 1, open: 50, high: 50, low: 50, close: 50, volume: 0, symbol }]);
const ranOn: unknown[][] = [];

vi.mock("../lab-batch", () => ({
  rangeBars: (symbol: string) => rangeBars(symbol),
  errorDetail: (e: unknown) => ({ message: e instanceof Error ? e.message : String(e) }),
  BatchSymbols: class {
    run<T>(_symbols: unknown, run: (s: undefined) => Promise<T>) {
      return run(undefined);
    }
    dispose() {}
  },
}));
vi.mock("../lab-pool", () => ({
  LabPool: class {
    size = 1;
    use<T>(job: (engines: unknown) => Promise<T>) {
      return job({});
    }
    dispose() {}
  },
}));
vi.mock("../../chart/indicators/strategy-entries", () => ({
  runStrategyOnce: async (_id: string, _engines: unknown, bars: unknown[]) => {
    ranOn.push(bars);
    return {
      report: {
        currency: "USD",
        properties: { initialCapital: 1000 },
        trades: [],
        equity: bars.map(() => 1000),
        range: { from: 0, to: 0 },
        performance: { all: { netProfit: 0, netProfitPercent: 0, totalTrades: 0, percentProfitable: null, profitFactor: null }, maxStrategyDrawDown: 0, maxStrategyDrawDownPercent: 0, sharpeRatio: null },
      },
    };
  },
}));
vi.mock("../../chart/indicators/script-chart", () => ({ scriptChartContext: () => ({}), symbolDetailsLoaded: async () => {} }));
vi.mock("../../chart/indicators/script-studies", () => ({ scriptIdOfStudy: () => null }));
vi.mock("../../../data/oakscript-store", () => ({ loadScript: () => null }));
vi.mock("../../../data/datafeed", () => ({ isIntradayInterval: () => false }));
vi.mock("../../../data/screen-telemetry", () => ({ trackScreenAction: () => {} }));

import { runSymbolList, symbolBatch } from "../symbol-runs";
import { resetLabRuns } from "../../../data/lab-runs";
import type { LabRunSetup } from "../../../data/script-lab";

const chartBars = [{ time: 1, open: 20, high: 20, low: 20, close: 20, volume: 0 }];
const setup = (symbol: string) =>
  ({ symbol, interval: "1D", session: "RTH", chart: {}, heikinAshi: false, transformed: false, bars: chartBars, range: { from: 0, to: 10 }, pinned: false }) as unknown as LabRunSetup;

describe("symbol list: the bars of each run", () => {
  beforeEach(() => {
    resetLabRuns();
    rangeBars.mockClear();
    ranOn.length = 0;
  });

  it("TSX:T on a NYSE:T chart runs on the bars of TSX:T", async () => {
    await runSymbolList("strategy:x", "X", {}, setup("NYSE:T"), ["TSX:T"]);
    expect(symbolBatch()?.rows[0].state).toBe("done");
    expect(rangeBars).toHaveBeenCalledWith("TSX:T");
    expect(ranOn[0]).not.toBe(chartBars);
  });

  it("the chart's own symbol runs on the chart's bars, another ticker on its own", async () => {
    await runSymbolList("strategy:x", "X", {}, setup("NYSE:T"), ["NYSE:T", "NYSE:IBM"]);
    expect(rangeBars.mock.calls.map((c) => c[0])).toEqual(["NYSE:IBM"]);
  });
});
