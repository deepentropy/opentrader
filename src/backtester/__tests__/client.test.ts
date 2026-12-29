/**
 * The window's side of the backtest worker: what a run resolves or rejects with (a reply, a newer run of its channel,
 * a run that does not end, a crash, a stop), and what a new worker is sent again (the bars of the runs on the charts,
 * the bar magnifier series).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWorkers } from "../../data/__tests__/fake-worker";
import type { BacktestReport } from "../types";
import type { BacktestOutput, BacktestRequest, IntrabarsRef } from "../worker-types";

vi.mock("../worker?worker&url", () => ({ default: "worker.js" }));
vi.mock("../../data/error-reports", () => ({ reportWorkerError: () => {}, reportWorkerLoad: () => {} }));

/** The bar magnifier series of a magnified run: `ref` gets the versions the client sent its worker. */
const magnifier = vi.hoisted(() => ({ ref: (_sent: Map<string, number>): unknown => undefined }));
vi.mock("../intrabars", () => ({
  intrabarsRef: async (magnify: boolean, _heikinAshi: unknown, _bars: unknown, _chart: unknown, sent: Map<string, number>) => (magnify ? magnifier.ref(sent) : undefined),
}));

/** The workers answer nothing: the tests reply by hand. */
const fake = fakeWorkers<BacktestRequest>();

import { BacktestClient, BacktestFailed } from "../client";

const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ time: i * 60, open: 1, high: 1, low: 1, close: 1 + i }));
const req = (n: number) => ({ strategy: "s", bars: bars(n) });
const report = (name: string) => ({ name }) as unknown as BacktestReport;
const NO_BARS = "The worker no longer has the bars of this run.";

/** How `p` ended so far. */
function watch(p: Promise<BacktestOutput | null>): { done: boolean; output?: BacktestOutput | null; error?: unknown } {
  const seen: { done: boolean; output?: BacktestOutput | null; error?: unknown } = { done: false };
  p.then(
    (output) => Object.assign(seen, { done: true, output }),
    (error: unknown) => Object.assign(seen, { done: true, error }),
  );
  return seen;
}

/** The message of the BacktestFailed a run rejected with. */
function failure(seen: { error?: unknown }): string | undefined {
  expect(seen.error).toBeInstanceOf(BacktestFailed);
  const err = seen.error as BacktestFailed;
  expect(err.detail.message).toBe(err.message);
  return err.message;
}

/** Lets the client post what it was asked (a run waits for its magnifier series first) and take the replies given. */
const turn = () => vi.advanceTimersByTimeAsync(0);

describe("backtest client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fake.workers.length = 0;
    magnifier.ref = () => undefined;
  });
  afterEach(() => vi.useRealTimers());

  it("resolves a run with the worker's reply, and rejects it with the error of a run that failed", async () => {
    const client = new BacktestClient();
    const run = watch(client.run("a", req(5)));
    await turn();
    expect(fake.workers).toHaveLength(1);
    expect(fake.workers[0].posted).toEqual([{ id: 1, strategy: "s", bars: bars(5) }]);
    fake.workers[0].reply({ id: 1, ok: true, report: report("r"), visuals: { plots: {} } });
    await turn();
    expect(run.output).toEqual({ report: report("r"), visuals: { plots: {} } });

    const failed = watch(client.run("a", req(5)));
    await turn();
    // The same worker takes it.
    expect(fake.workers).toHaveLength(1);
    const error = { message: "Cannot use a negative quantity.", code: "RE10141", bar: 12 };
    fake.workers[0].reply({ id: 2, ok: false, error });
    await turn();
    expect(failure(failed)).toBe(error.message);
    expect((failed.error as BacktestFailed).detail).toEqual(error);
  });

  it("resolves the older run of a channel with null when a newer one is posted, and no longer waits for it", async () => {
    const client = new BacktestClient();
    const older = watch(client.run("a", req(5)));
    const other = watch(client.run("b", req(5)));
    await vi.advanceTimersByTimeAsync(10_000);
    const newer = watch(client.run("a", req(6)));
    await turn();
    expect(older).toEqual({ done: true, output: null });
    expect(other.done).toBe(false);
    expect(newer.done).toBe(false);

    // The other channel's run is answered; the older run's reply, still to come from the worker, is dropped.
    fake.workers[0].reply({ id: 2, ok: true, report: report("b") });
    fake.workers[0].reply({ id: 1, ok: true, report: report("old") });
    await turn();
    expect(other.output).toEqual({ report: report("b"), visuals: undefined });
    expect(older.output).toBeNull();

    // The older run's deadline went with it: the worker lives until the newer run's own.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fake.workers[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.workers[0].terminated).toBe(true);
    expect(failure(newer)).toBe("Timed out after 20s.");
  });

  it("resolves a run with null, without posting it, when a newer one of its channel started while it fetched its magnifier series", async () => {
    const client = new BacktestClient();
    let arrive: (ref: undefined) => void = () => {};
    magnifier.ref = () => new Promise<undefined>((resolve) => (arrive = resolve));
    const older = watch(client.run("a", req(5), { magnify: true }));
    const newer = watch(client.run("a", req(6)));
    await turn();
    expect(fake.workers[0].posted.map((m) => m.bars.length)).toEqual([6]);
    arrive(undefined);
    await turn();
    expect(older).toEqual({ done: true, output: null });
    expect(fake.workers[0].posted).toHaveLength(1);
    expect(newer.done).toBe(false);
  });

  it("ends the worker of a run that does not finish in 20 s: that run times out, the others are told it was stopped", async () => {
    const client = new BacktestClient();
    const slow = watch(client.run("a", req(5)));
    await vi.advanceTimersByTimeAsync(1000);
    const behind = watch(client.run("b", req(5)));
    await vi.advanceTimersByTimeAsync(18_999);
    expect(slow.done).toBe(false);
    expect(fake.workers[0].terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(failure(slow)).toBe("Timed out after 20s.");
    expect(failure(behind)).toBe("The backtest did not finish within 20s and was stopped.");
    expect(fake.workers[0].terminated).toBe(true);

    // The next run starts a new worker; the deadline of the run behind went with the old one.
    const next = watch(client.run("a", req(5)));
    await turn();
    expect(fake.workers).toHaveLength(2);
    expect(fake.workers[1].posted.map((m) => m.id)).toEqual([3]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.workers[1].terminated).toBe(false);
    expect(next.done).toBe(false);
  });

  it("rejects every run when the worker crashes, and starts a new worker for the next run", async () => {
    const client = new BacktestClient();
    const a = watch(client.run("a", req(5)));
    const b = watch(client.run("b", req(5)));
    await turn();
    fake.workers[0].crash();
    await turn();
    expect(failure(a)).toBe("The backtest worker crashed.");
    expect(failure(b)).toBe("The backtest worker crashed.");
    expect(fake.workers[0].terminated).toBe(true);

    void client.run("a", req(5));
    await turn();
    expect(fake.workers).toHaveLength(2);
    expect(fake.workers[1].posted).toHaveLength(1);
  });

  it("dispose stops the worker and rejects the runs in flight; the client starts a new worker afterwards", async () => {
    const client = new BacktestClient();
    // Nothing started: nothing to stop.
    client.dispose();
    expect(fake.workers).toHaveLength(0);

    const a = watch(client.run("a", req(5)));
    const b = watch(client.run("b", req(5)));
    await turn();
    client.dispose();
    await turn();
    expect(failure(a)).toBe("The backtest was stopped.");
    expect(failure(b)).toBe("The backtest was stopped.");
    expect(fake.workers[0].terminated).toBe(true);
    // Their deadlines went with the worker.
    await vi.advanceTimersByTimeAsync(20_000);

    const next = watch(client.run("a", req(5)));
    await turn();
    expect(fake.workers).toHaveLength(2);
    fake.workers[1].reply({ id: 3, ok: true, report: report("r") });
    await turn();
    expect(next.output).toEqual({ report: report("r"), visuals: undefined });
  });

  it("sends a chart's run the bars that changed, and all of them once more when the worker no longer has the others", async () => {
    const client = new BacktestClient();
    const first = watch(client.run("chart", req(10), { live: true }));
    await turn();
    const worker = fake.workers[0];
    expect(worker.posted[0]).toEqual({ id: 1, strategy: "s", bars: bars(10), live: { key: "chart", from: 0, base: null } });
    worker.reply({ id: 1, ok: true, report: report("r1"), visuals: { plots: {} }, live: { id: 7, delta: false, fullRunReason: "It reads the last bar." } });
    await turn();
    expect(first.output).toEqual({ report: report("r1"), visuals: { plots: {} }, fullRunReason: "It reads the last bar." });

    // One more bar: it alone is sent, with the result the client holds.
    const second = watch(client.run("chart", req(11), { live: true }));
    await turn();
    expect(worker.posted[1]).toEqual({ id: 2, strategy: "s", bars: bars(11).slice(10), live: { key: "chart", from: 10, base: 7 } });
    worker.reply({ id: 2, ok: false, resend: true, error: { message: NO_BARS } });
    await turn();
    expect(second.done).toBe(false);
    expect(worker.posted[2]).toEqual({ id: 3, strategy: "s", bars: bars(11), live: { key: "chart", from: 0, base: null } });
    worker.reply({ id: 3, ok: true, report: report("r2"), live: { id: 8, delta: false, fullRunReason: null } });
    await turn();
    expect(second.output).toEqual({ report: report("r2"), visuals: undefined, fullRunReason: null });

    // Sent whole and asked for again: the run fails, and the next one sends all its bars.
    const third = watch(client.run("chart", req(12), { live: true }));
    await turn();
    expect(worker.posted[3].live).toEqual({ key: "chart", from: 11, base: 8 });
    worker.reply({ id: 4, ok: false, resend: true, error: { message: NO_BARS } });
    await turn();
    expect(worker.posted[4].live).toEqual({ key: "chart", from: 0, base: null });
    worker.reply({ id: 5, ok: false, resend: true, error: { message: NO_BARS } });
    await turn();
    expect(failure(third)).toBe(NO_BARS);
    expect(worker.posted).toHaveLength(5);
    void client.run("chart", req(12), { live: true });
    await turn();
    expect(worker.posted[5].live).toEqual({ key: "chart", from: 0, base: null });
  });

  it("a run that is not on a chart is not sent again: the worker's request for its bars fails it", async () => {
    const client = new BacktestClient();
    const run = watch(client.run("a", req(5)));
    await turn();
    fake.workers[0].reply({ id: 1, ok: false, resend: true, error: { message: NO_BARS } });
    await turn();
    expect(failure(run)).toBe(NO_BARS);
    expect(fake.workers[0].posted).toHaveLength(1);
  });

  it("a failed run on a chart sends all its bars the next time", async () => {
    const client = new BacktestClient();
    void client.run("chart", req(10), { live: true });
    await turn();
    fake.workers[0].reply({ id: 1, ok: true, report: report("r"), live: { id: 7, delta: false, fullRunReason: null } });
    await turn();
    const failed = watch(client.run("chart", req(11), { live: true }));
    await turn();
    fake.workers[0].reply({ id: 2, ok: false, error: { message: "Division by zero." } });
    await turn();
    expect(failure(failed)).toBe("Division by zero.");
    void client.run("chart", req(12), { live: true });
    await turn();
    expect(fake.workers[0].posted[2].live).toEqual({ key: "chart", from: 0, base: null });
  });

  describe("what the worker held is sent whole to the worker that replaces it", () => {
    const series: IntrabarsRef = { key: "AAPL|1|RTH", version: 4, interval: "1" };
    const ends: Record<string, (client: BacktestClient) => Promise<void>> = {
      "a crash": async () => {
        fake.workers[0].crash();
      },
      "a run that does not finish": async (client) => {
        void client.run("endless", req(3)).catch(() => {});
        await vi.advanceTimersByTimeAsync(20_000);
      },
      "a stop": async (client) => {
        client.dispose();
      },
    };

    it.each(Object.keys(ends))("after %s", async (how) => {
      const client = new BacktestClient();
      // As the real one: the bars ride with the request unless the worker was sent this version.
      magnifier.ref = (sent) => (sent.get(series.key) === series.version ? series : { ...series, bars: bars(3) });
      void client.run("chart", req(10), { live: true, magnify: true });
      await turn();
      expect(fake.workers[0].posted[0].intrabars).toEqual({ ...series, bars: bars(3) });
      fake.workers[0].reply({ id: 1, ok: true, report: report("r"), live: { id: 7, delta: false, fullRunReason: null } });
      await turn();

      // The worker has the series and the chart's bars.
      void client.run("chart", req(11), { live: true, magnify: true });
      await turn();
      expect(fake.workers[0].posted[1].intrabars).toEqual(series);
      expect(fake.workers[0].posted[1].live).toEqual({ key: "chart", from: 10, base: 7 });
      fake.workers[0].reply({ id: 2, ok: true, report: report("r"), live: { id: 8, delta: false, fullRunReason: null } });
      await turn();

      await ends[how](client);
      await turn();
      expect(fake.workers[0].terminated).toBe(true);
      void client.run("chart", req(12), { live: true, magnify: true });
      await turn();
      expect(fake.workers).toHaveLength(2);
      const sent = fake.workers[1].posted[0];
      expect(sent.intrabars).toEqual({ ...series, bars: bars(3) });
      expect(sent.live).toEqual({ key: "chart", from: 0, base: null });
      expect(sent.bars).toHaveLength(12);
    });
  });
});
