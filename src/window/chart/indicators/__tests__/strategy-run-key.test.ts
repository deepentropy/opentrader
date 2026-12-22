import { describe, expect, it, vi } from "vitest";

// The backtests the chart asks for, answered at once.
const backtests = vi.hoisted(() => ({ runs: 0 }));
vi.mock("../../../../backtester/client", () => ({
  BacktestFailed: class extends Error {},
  getBacktestClient: () => ({
    run: async () => {
      backtests.runs++;
      return { report: null, visuals: null, fullRunReason: null };
    },
  }),
}));
vi.mock("../../../../data/app-events", () => ({ emitAppEvent: () => undefined }));

import { STRATEGIES } from "../../../../backtester/strategies";
import { strategyTester } from "../../../../data/strategy-tester-store";
import { getStrategyEntry, releaseStrategyRuns, strategyId } from "../strategy-entries";

const bars = Array.from({ length: 10 }, (_, i) => ({ time: 1_790_812_800 + i * 300, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("strategy run key", () => {
  it("does not run the backtest again when only the clock moved: a report drawn asks for no other run (#249)", async () => {
    const entry = getStrategyEntry(strategyId(STRATEGIES[0].key))!;
    const calc = entry.calculate as unknown as (b: unknown, i: unknown, ctx: unknown) => unknown;
    const chart = { chartId: "c", studyId: strategyId(STRATEGIES[0].key), tickerid: "LOCAL:EUR", timeframe: "5", sessionType: "regular" };
    calc(bars, {}, { ...chart, now: 1_000 });
    await settle();
    const runs = backtests.runs;
    expect(runs).toBe(1);
    calc(bars, {}, { ...chart, now: 2_000 });
    await settle();
    expect(backtests.runs).toBe(runs);
    // A new bar still runs it (a live update: after the pause of the run before, live-pace.ts).
    calc([...bars, { ...bars[9], time: bars[9].time + 300 }], {}, { ...chart, now: 3_000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await settle();
    expect(backtests.runs).toBe(runs + 1);
  });
});

describe("runs of a strategy on a chart that goes", () => {
  const key = STRATEGIES[0].key;
  const id = strategyId(key);
  const calculate = (chartId: string) =>
    (getStrategyEntry(id)!.calculate as unknown as (b: unknown, i: unknown, ctx: unknown) => unknown)(bars, {}, { chartId, studyId: id, tickerid: "LOCAL:EUR", timeframe: "5", sessionType: "regular" });

  it("a run that ends after the chart closed leaves nothing in the tester", async () => {
    calculate("closed");
    expect(strategyTester.run("closed", key)?.status).toBe("running");
    releaseStrategyRuns("closed");
    strategyTester.dropChart("closed");
    await settle();
    expect(strategyTester.run("closed", key)).toBeUndefined();
  });

  it("the runs of the studies still on the chart stay, a removed one is dropped", async () => {
    calculate("open");
    await settle();
    const runs = backtests.runs;
    releaseStrategyRuns("open", [id, "rsi"]);
    releaseStrategyRuns("other");
    calculate("open");
    await settle();
    expect(backtests.runs).toBe(runs);
    releaseStrategyRuns("open", ["rsi"]);
    calculate("open");
    await settle();
    expect(backtests.runs).toBe(runs + 1);
  });
});
