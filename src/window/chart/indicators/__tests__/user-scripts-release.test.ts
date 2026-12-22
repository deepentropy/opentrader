/*
 * A user script's run on a chart (its last result, error and logs) goes with the chart or the study, and only then.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({
  generation: 1,
  compile: vi.fn(async () => ({ title: "S", shortTitle: "S", overlay: true, inputConfig: [], plotConfig: [], defaultInputs: {} })),
  update: vi.fn(),
}));
vi.mock("../../../oakscript/engine", () => ({
  getOakEngine: () => engine,
  OakEngineError: class OakEngineError extends Error {
    detail: { message: string; missing?: unknown[] };
    constructor(detail: { message: string }) {
      super(detail.message);
      this.detail = detail;
    }
  },
}));
vi.mock("../../../../data/oakscript-store", () => ({
  loadScript: () => ({ id: "s1", name: "S", source: "//@version=6", meta: undefined }),
  saveCompiledMeta: () => {},
}));
vi.mock("../../../../data/app-events", () => ({ emitAppEvent: () => {}, onAppEvent: () => () => {} }));
vi.mock("../../../../data/plugin-scripts", () => ({ onPluginScriptsChanged: () => () => {} }));

import { getUserIndicatorEntry, releaseUserScriptRuns, userScriptErrors, userScriptFullRunReason, userScriptLogs } from "../user-scripts";

const bars = [1, 2, 3].map((i) => ({ time: i * 300, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

const calculate = (chartId: string, studyId = "user:s1") =>
  (getUserIndicatorEntry("user:s1")!.calculate as unknown as (b: unknown, i: unknown, c: unknown) => { pending?: boolean; logs?: { message: string }[] })(
    bars, {}, { chartId, studyId, tickerid: "NASDAQ:AAA", timeframe: "5" });
/** The next worker run ends with this log line. */
const answers = (message: string) => engine.update.mockResolvedValueOnce({ result: { plots: {}, logs: [{ message }] }, fullRunReason: null });

describe("runs of a user script on the charts", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const chart of ["7", "8"]) releaseUserScriptRuns(chart);
    engine.update.mockReset();
  });

  it("a closed chart's error and logs are not the script's any more", async () => {
    engine.update.mockRejectedValueOnce(new Error("Cannot divide by zero (AAA)"));
    calculate("7");
    await settle();
    expect(userScriptErrors("s1")).toEqual(["Cannot divide by zero (AAA)"]);
    answers("chart 8");
    calculate("8");
    await settle();

    releaseUserScriptRuns("7");
    expect(userScriptErrors("s1")).toEqual([]);
    expect(userScriptLogs("s1", "user:s1")).toEqual([{ message: "chart 8" }]);
    // The chart left keeps its result: nothing is calculated again.
    expect(calculate("8").logs).toEqual([{ message: "chart 8" }]);
    expect(engine.update).toHaveBeenCalledTimes(2);
  });

  it("a removed study goes, the chart's other studies stay", async () => {
    answers("first");
    calculate("7");
    await settle();
    answers("second");
    calculate("7", "user:s1#2");
    await settle();
    releaseUserScriptRuns("7", ["rsi", "user:s1#2"]);
    expect(userScriptLogs("s1", "user:s1")).toBeNull();
    expect(userScriptLogs("s1", "user:s1#2")).toEqual([{ message: "second" }]);
  });

  it("a run that ends after its chart closed is not kept", async () => {
    let end!: (v: unknown) => void;
    engine.update.mockReturnValueOnce(new Promise((r) => (end = r)));
    calculate("7");
    await settle();
    releaseUserScriptRuns("7");
    end({ result: { plots: {}, logs: [{ message: "late" }] }, fullRunReason: "why" });
    await settle();
    expect(userScriptLogs("s1")).toBeNull();
    expect(userScriptFullRunReason("s1")).toBeNull();
  });

  it("a study added again while its run ends calculates after it, not beside it", async () => {
    let end!: (v: unknown) => void;
    engine.update.mockReturnValueOnce(new Promise((r) => (end = r)));
    calculate("7");
    await settle();
    releaseUserScriptRuns("7", []);
    expect(calculate("7").pending).toBe(true);
    await settle();
    expect(engine.update).toHaveBeenCalledTimes(1);
    end({ result: { plots: {}, logs: [{ message: "added again" }] }, fullRunReason: null });
    await settle();
    expect(calculate("7").logs).toEqual([{ message: "added again" }]);
  });
});
