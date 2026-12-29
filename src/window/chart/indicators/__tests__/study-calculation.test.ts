// The calculating half of a study (study-calculation.ts), with no chart at all: the result of a calculation in the
// page, its status (failed, loading) and the version the studies reading it watch.
import { describe, expect, it, vi } from "vitest";
import type { Bar } from "oakscriptjs";
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import { MissingSymbolDataError } from "oakscriptjs/script";

vi.mock("../registry", () => ({ isLibraryEntry: () => false, getIndicatorEntry: () => undefined }));
vi.mock("../study-worker-host", () => ({ studyWorkersAvailable: () => false, calculateInWorker: () => new Promise(() => {}) }));

import { StudyCalculation, type StudyCalcContext } from "../study-calculation";
import { INVALID_SYMBOL, studyErrorOf } from "../study-error";

const DAY = 86_400;
const T0 = 1_700_000_000;
const bars: Bar[] = Array.from({ length: 5 }, (_, i) => ({ time: T0 + i * DAY, open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 100 + i }));

function study(calculate: (b: Bar[], inputs: Record<string, unknown>, ctx: StudyCalcContext) => unknown): IndicatorRegistryEntry {
  return { id: "line", name: "Line study", overlay: true, inputConfig: [], plotConfig: [{ id: "plot0", title: "Value" }], defaultInputs: {}, calculate } as unknown as IndicatorRegistryEntry;
}

describe("StudyCalculation", () => {
  it("calculates in the page with the chart context and moves the version with each new result", () => {
    const calc = new StudyCalculation("c1", "line#2");
    calc.setScriptChart({ timeframe: "1D", tickerid: "AAPL" } as never);
    let seen: StudyCalcContext | null = null;
    const e = study((b, inputs, ctx) => {
      seen = ctx;
      return { plots: { plot0: b.map((x) => ({ time: x.time, value: x.close + Number(inputs.add) })) } };
    });
    const result = calc.calculate(e, bars, { add: 1 }, {});
    calc.noteResult();
    const first = calc.resultVersion();
    expect(result.plots.plot0[4]).toEqual({ time: T0 + 4 * DAY, value: 16 });
    expect([seen!.chartId, seen!.studyId, seen!.timeframe, seen!.realtime]).toEqual(["c1", "line#2", "1D", false]);
    expect([calc.error, calc.loading, calc.workerResult, first > 0]).toEqual([null, false, null, true]);
    calc.noteResult();
    expect(calc.resultVersion()).toBe(first);
    calc.calculate(e, bars, { add: 2 }, {});
    calc.noteResult();
    expect(calc.resultVersion()).not.toBe(first);
  });

  it("holds the status of a study that fails or waits, and drops it when a render does not calculate", () => {
    const calc = new StudyCalculation("c1", undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = study(() => {
      throw new Error("no volume");
    });
    expect(calc.calculate(failing, bars, {}, {})).toBeNull();
    expect([calc.error, calc.loading]).toEqual([{ kind: "error", title: "Runtime error", message: "no volume" }, false]);
    const waiting = study(() => {
      throw new MissingSymbolDataError([{ symbol: "MSFT", timeframe: "1D" }]);
    });
    expect(calc.calculate(waiting, bars, {}, {})).toBeNull();
    expect([calc.error, calc.loading]).toEqual([null, true]);
    calc.skip();
    expect([calc.error, calc.loading]).toEqual([null, false]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("does not start a worker job for a study that calculates in the page", () => {
    const calc = new StudyCalculation("c1", undefined);
    calc.setOnCalculated(() => {});
    let calls = 0;
    const e = study(() => ({ plots: { plot0: [] }, n: calls++ }));
    expect([calc.startLiveJob(e, bars, {}, {}), calls]).toEqual([false, 0]);
  });
});

describe("the status of a failed study", () => {
  it("names a symbol that does not exist, the study's own title, else a runtime error", () => {
    expect(studyErrorOf(new Error("Invalid symbol: XX"))).toBe(INVALID_SYMBOL);
    expect(studyErrorOf(Object.assign(new Error("needs volume"), { studyTitle: "No volume" }))).toEqual({ kind: "error", title: "No volume", message: "needs volume" });
    expect(studyErrorOf("boom")).toEqual({ kind: "error", title: "Runtime error", message: "boom" });
  });
});
