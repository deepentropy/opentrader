/**
 * A backtest fetches the bar magnifier's bars before it posts to its worker. When that worker ends meanwhile (another
 * request ran past its deadline, a crash), the backtest runs on the worker that takes its place instead of waiting
 * for an answer that never comes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWorkers } from "../../../data/__tests__/fake-worker";

type Msg = { id: number; type: string; scriptId: string };

vi.mock("../oakscript-worker?worker&url", () => ({ default: "oakscript-worker.js" }));
vi.mock("../../../data/error-reports", () => ({ reportWorkerError: () => {}, reportWorkerLoad: () => {} }));
const fetched = vi.hoisted(() => ({ release: [] as (() => void)[] }));
vi.mock("../../../backtester/intrabars", () => ({
  intrabarsRef: () => new Promise<undefined>((resolve) => fetched.release.push(() => resolve(undefined))),
}));

const fake = fakeWorkers<Msg>((worker) => (msg) => {
  setTimeout(() => {
    if (worker.terminated) return;
    worker.reply(
      msg.type === "compile"
        ? { id: msg.id, type: "compile", ok: true, meta: { title: msg.scriptId, overlay: true } }
        : { id: msg.id, type: "backtest", ok: true, report: { worker: worker.index }, visuals: {} },
    );
  }, 1);
});

import { OakEngine } from "../engine";

describe("script engine: a worker that ends before a backtest is posted to it", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fake.workers.length = 0;
    fetched.release.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("runs the backtest on the worker that takes its place", async () => {
    const engine = new OakEngine(1);
    const compiled = engine.compile("s1", "source");
    await vi.advanceTimersByTimeAsync(10);
    await compiled;
    const run = engine.backtest("s1", [{ time: 0, open: 1, high: 1, low: 1, close: 1 }], undefined, undefined, undefined, false, true);
    await vi.advanceTimersByTimeAsync(10);
    expect(fetched.release).toHaveLength(1);
    // The worker ends while the bars are fetched.
    fake.workers[0].crash();
    fetched.release[0]();
    await vi.advanceTimersByTimeAsync(10);
    // The second try fetches again, then posts to the new worker.
    expect(fetched.release).toHaveLength(2);
    fetched.release[1]();
    await vi.advanceTimersByTimeAsync(10);
    expect((await run).report).toEqual({ worker: 1 });
    expect(fake.workers[0].posted.filter((m) => m.type === "backtest")).toHaveLength(0);
  });
});
