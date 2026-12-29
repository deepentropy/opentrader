import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChartBar } from "../chart-state-registry";
import type { Operand } from "../alert-store";

// The three reads of a study the alert engine makes at each price: an operand's value, a condition, the alert()
// calls. Each on the chart's bars when a chart shows the series, else on the fetched ones with the last bar brought
// to the price, computed again when the bars change and at most once a second.
type Calculate = (bars: ChartBar[], inputs: unknown, chart: { studyId: string }) => unknown;
const mocks = vi.hoisted(() => ({
  entries: new Map<string, { calculate: Calculate; plotConfig: { id: string }[]; defaultInputs: unknown }>(),
  charted: null as ChartBar[] | null,
  legend: null as number | null,
  fetched: [] as ChartBar[],
  rules: [] as unknown[],
  getBars: 0,
}));
vi.mock("../../window/chart/indicators/script-chart", () => ({ scriptChartContext: () => ({ timeframe: "5" }), symbolDetails: () => null }));
vi.mock("../../window/chart/indicators/registry", () => ({ getIndicatorEntry: (id: string) => mocks.entries.get(id) }));
vi.mock("../chart-state-registry", () => ({
  chartBars: () => mocks.charted,
  chartLastPrice: () => null,
  indicatorPlotValue: () => mocks.legend,
}));
vi.mock("../alert-bars", async (original) => ({ ...(await original<typeof import("../alert-bars")>()), engineRules: () => mocks.rules }));
vi.mock("../alert-condition", async (original) => ({ ...(await original<typeof import("../alert-condition")>()), conditionRules: (r: unknown) => [r] }));
vi.mock("../datafeed", () => ({
  isSupportedResolution: () => true,
  getBars: async () => {
    mocks.getBars++;
    return { bars: mocks.fetched };
  },
}));

import { clearStudyCaches, indicatorOperandValue, pollDrawingBars, studyAlertCallsNow, studyConditionNow } from "../alert-studies";

type StudyOp = Extract<Operand, { kind: "indicator" }>;
const op = (over: Partial<StudyOp> = {}): StudyOp => ({ kind: "indicator", indicatorId: "study", ...over }) as StudyOp;
const bar = (i: number, close = 10 + i): ChartBar => ({ time: 1_700_000_000 + i * 300, open: close, high: close + 1, low: close - 1, close, volume: 5 });
const BARS = [bar(0), bar(1), bar(2)];
const SERIES = 'AAPL|5|RTH|study|{"length":3}';

/** The study: its plot is the close, its condition "up" holds on a last close over 20, it calls alert() on it too. */
let calls: { bars: ChartBar[]; inputs: unknown; slot: string }[] = [];
let result: ((bars: ChartBar[]) => unknown) | null = null;
function study() {
  mocks.entries.set("study", {
    plotConfig: [{ id: "plot0" }, { id: "plot1" }],
    defaultInputs: { length: 3 },
    calculate: (bars, inputs, chart) => {
      calls.push({ bars, inputs, slot: chart.studyId });
      if (result) return result(bars);
      const last = bars[bars.length - 1];
      return {
        plots: { plot0: bars.map((b) => ({ time: b.time, value: b.close })), plot1: bars.map((b) => ({ time: b.time, value: null })) },
        alerts: [{ id: "up", triggered: last.close > 20 }],
        alertCalls: last.close > 20 ? [{ time: last.time, message: "up", freq: "all" }] : [],
      };
    },
  });
}

/** The series is not on a chart: its bars are the ones fetched for a rule that reads a study. */
async function fetchedOnly(bars: ChartBar[]) {
  mocks.charted = null;
  mocks.fetched = bars;
  mocks.rules = [{ symbol: "AAPL", resolution: "5", session: "RTH", left: { kind: "indicator" }, right: { kind: "value" } }];
  await pollDrawingBars();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  calls = [];
  result = null;
  mocks.entries.clear();
  mocks.charted = BARS;
  mocks.legend = null;
  mocks.fetched = [];
  mocks.rules = [];
  mocks.getBars = 0;
  clearStudyCaches();
  study();
});
afterEach(async () => {
  // The fetched bars are kept per series: none left for the next test.
  mocks.rules = [];
  await pollDrawingBars();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a study operand's value now", () => {
  it("is the last value of its plot on the chart's bars, with the study's own inputs by default", () => {
    expect(indicatorOperandValue("AAPL", op({ inputs: { length: 9 } }), "5", "RTH", 99)).toBe(12);
    expect(calls).toHaveLength(1);
    // The chart's bars as they are: the price is theirs already.
    expect(calls[0].bars.map((b) => b.close)).toEqual([10, 11, 12]);
    expect(calls[0].inputs).toEqual({ length: 9 });
    expect(calls[0].slot).toBe("");
    mocks.legend = null;
    expect(indicatorOperandValue("AAPL", op(), "5", "RTH", 99)).toBe(12);
    expect(calls[1].inputs).toEqual({ length: 3 });
  });

  it("has none without the study, the plot, or a plot with values", () => {
    expect(indicatorOperandValue("AAPL", op({ indicatorId: "gone" }), "5", "RTH", 1)).toBeNull();
    expect(indicatorOperandValue("AAPL", op({ plot: 7 }), "5", "RTH", 1)).toBeNull();
    expect(indicatorOperandValue("AAPL", op({ output: "nothing" }), "5", "RTH", 1)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(indicatorOperandValue("AAPL", op({ plot: 1, inputs: {} }), "5", "RTH", 1)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("an alert without inputs of its own reads the charted study's value", () => {
    mocks.legend = 42;
    expect(indicatorOperandValue("AAPL", op(), "5", "RTH", 1)).toBe(42);
    expect(calls).toHaveLength(0);
    // With its own inputs, it is computed.
    expect(indicatorOperandValue("AAPL", op({ inputs: { length: 3 } }), "5", "RTH", 1)).toBe(12);
  });

  it("is computed again when the bars change, at most once a second", () => {
    const read = () => indicatorOperandValue("AAPL", op({ inputs: {} }), "5", "RTH", 1);
    expect(read()).toBe(12);
    expect(read()).toBe(12);
    expect(calls).toHaveLength(1);
    // A new price within the second: the value kept.
    mocks.charted = [bar(0), bar(1), bar(2, 30)];
    vi.advanceTimersByTime(999);
    expect(read()).toBe(12);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(read()).toBe(30);
    expect(calls).toHaveLength(2);
    // The same bars later: not computed again.
    vi.advanceTimersByTime(60_000);
    expect(read()).toBe(30);
    expect(calls).toHaveLength(2);
    // Each plot and each inputs has its own value.
    expect(indicatorOperandValue("AAPL", op({ inputs: {}, plot: 1 }), "5", "RTH", 1)).toBeNull();
    expect(indicatorOperandValue("AAPL", op({ inputs: { length: 2 } }), "5", "RTH", 1)).toBe(30);
    expect(calls).toHaveLength(4);
    clearStudyCaches();
    expect(read()).toBe(30);
    expect(calls).toHaveLength(5);
  });

  it("without a chart, asks for the bars, then reads the fetched ones with their last bar at the price", async () => {
    mocks.charted = null;
    mocks.rules = [{ symbol: "AAPL", resolution: "5", session: "RTH", left: { kind: "indicator" }, right: { kind: "value" } }];
    mocks.fetched = BARS;
    expect(indicatorOperandValue("AAPL", op({ inputs: {} }), "5", "RTH", 50)).toBeNull();
    expect(calls).toHaveLength(0);
    await vi.waitFor(() => expect(mocks.getBars).toBe(1));
    await pollDrawingBars(true);
    expect(indicatorOperandValue("AAPL", op({ inputs: {} }), "5", "RTH", 50)).toBe(50);
    expect(calls[0].bars[2]).toEqual({ ...BARS[2], close: 50, high: 50, low: 11 });
    expect(calls[0].bars[1]).toEqual(BARS[1]);
    // A price under the bar's low.
    vi.advanceTimersByTime(1000);
    expect(indicatorOperandValue("AAPL", op({ inputs: {} }), "5", "RTH", 2)).toBe(2);
    expect(calls[1].bars[2]).toEqual({ ...BARS[2], close: 2, high: 13, low: 2 });
    // No price: the bars as fetched.
    vi.advanceTimersByTime(1000);
    expect(indicatorOperandValue("AAPL", op({ inputs: {} }), "5", "RTH", NaN)).toBe(12);
    expect(calls[2].bars[2]).toEqual(BARS[2]);
  });

  it("a study that fails has no value, and is asked again at the next second", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    result = () => {
      throw new Error("broken");
    };
    const read = () => indicatorOperandValue("AAPL", op({ inputs: {} }), "5", "RTH", 1);
    expect(read()).toBeNull();
    expect(warn.mock.calls[0][0]).toBe("[alerts] indicator compute failed for study");
    expect(read()).toBeNull();
    expect(calls).toHaveLength(1);
    // The same bars, a second later: computed again, where a value would be kept.
    vi.advanceTimersByTime(1000);
    result = null;
    expect(read()).toBe(12);
    expect(calls).toHaveLength(2);
  });
});

describe("a study's condition now", () => {
  const read = (price = 1, o = op({ condition: { id: "up" } as StudyOp["condition"] })) => studyConditionNow("AAPL", o, "5", "RTH", price);

  it("is read on the newest bar, one run per series", () => {
    expect(read()).toBe(false);
    expect(calls[0].slot).toBe(SERIES);
    mocks.charted = [bar(0), bar(1), bar(2, 30)];
    vi.advanceTimersByTime(1000);
    expect(read()).toBe(true);
    expect(read()).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("has none without the study, a condition, or a result that tells", () => {
    expect(studyConditionNow("AAPL", op(), "5", "RTH", 1)).toBeNull();
    expect(read(1, op({ indicatorId: "gone", condition: { id: "up" } as StudyOp["condition"] }))).toBeNull();
    expect(calls).toHaveLength(0);
    expect(read(1, op({ condition: { id: "other" } as StudyOp["condition"] }))).toBeNull();
    expect(calls).toHaveLength(1);
    // Still running in its worker: asked again a second later, on the same bars.
    result = () => ({ pending: true });
    expect(read()).toBeNull();
    expect(read()).toBeNull();
    expect(calls).toHaveLength(2);
    result = null;
    vi.advanceTimersByTime(1000);
    expect(read()).toBe(false);
    expect(calls).toHaveLength(3);
  });

  it("without a chart, reads the fetched bars with their last bar at the price, whatever the price", async () => {
    mocks.charted = null;
    expect(read()).toBeNull();
    await vi.waitFor(() => expect(mocks.getBars).toBe(0));
    await fetchedOnly(BARS);
    expect(read(50)).toBe(true);
    expect(calls[0].bars[2]).toEqual({ ...BARS[2], close: 50, high: 50, low: 11 });
    vi.advanceTimersByTime(1000);
    expect(read(NaN)).toBe(false);
    expect(calls[1].bars[2]).toEqual({ ...BARS[2], close: NaN, high: NaN, low: NaN });
  });

  it("a study that fails has no condition", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    result = () => {
      throw new Error("broken");
    };
    expect(read()).toBeNull();
    expect(warn.mock.calls[0][0]).toBe("[alerts] study condition failed for study");
  });
});

describe("a script's alert() calls now", () => {
  const read = (price = 1) => studyAlertCallsNow("AAPL", op(), "5", "RTH", price);

  it("gives the run: its calls, its bars, the bars as charted and its newest bar", () => {
    mocks.charted = [bar(0), bar(1), bar(2, 30)];
    const run = read()!;
    expect(run.calls).toEqual([{ time: BARS[2].time, message: "up", freq: "all" }]);
    expect(run.given).toBe(mocks.charted);
    expect(run.bars.map((b) => b.close)).toEqual([10, 11, 30]);
    expect(run.newest).toBe(BARS[2].time);
    expect(calls[0].slot).toBe(SERIES);
    // The same bars: the same run.
    expect(read()).toBe(run);
    expect(calls).toHaveLength(1);
    // New bars: a new run, numbered after it.
    mocks.charted = [bar(0), bar(1), bar(2, 31)];
    vi.advanceTimersByTime(1000);
    const next = read()!;
    expect(next.seq).toBe(run.seq + 1);
    expect(calls).toHaveLength(2);
  });

  it("a script that gives its previous result again is the same run, read once", () => {
    const previous = { plots: {}, alertCalls: [] };
    result = () => previous;
    const run = read()!;
    mocks.charted = [bar(0), bar(1), bar(2, 31)];
    vi.advanceTimersByTime(1000);
    expect(read()).toBe(run);
    expect(calls).toHaveLength(2);
  });

  it("has none without the study or while it runs, and is asked again at the next second", () => {
    expect(studyAlertCallsNow("AAPL", op({ indicatorId: "gone" }), "5", "RTH", 1)).toBeNull();
    expect(calls).toHaveLength(0);
    result = () => ({ pending: true });
    expect(read()).toBeNull();
    expect(read()).toBeNull();
    expect(calls).toHaveLength(1);
    result = null;
    vi.advanceTimersByTime(1000);
    expect(read()!.calls).toEqual([]);
  });

  it("without a chart, reads the fetched bars with their last bar at the price, whatever the price", async () => {
    await fetchedOnly(BARS);
    const run = read(50)!;
    expect(run.calls).toHaveLength(1);
    expect(run.given[2]).toEqual({ ...BARS[2], close: 50, high: 50, low: 11 });
    vi.advanceTimersByTime(1000);
    expect(read(NaN)!.given[2]).toEqual({ ...BARS[2], close: NaN, high: NaN, low: NaN });
  });

  it("a script that fails has no calls", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    result = () => {
      throw new Error("broken");
    };
    expect(read()).toBeNull();
    expect(warn.mock.calls[0][0]).toBe("[alerts] alert() calls failed for study");
  });
});
