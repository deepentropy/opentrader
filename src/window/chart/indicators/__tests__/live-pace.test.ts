/**
 * Live pace of a script study (#448): a live update waits for the pause after the calculation before (3 × its time,
 * at most 3 s), the newest one replacing the one waiting; a change that is not a live update calculates at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLiveUpdate, LIVE_PAUSE_MAX_MS, livePause, LivePacer, type PacedJob } from "../live-pace";

type Job = PacedJob & { n: number };

describe("live pace of script studies", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A pacer whose jobs take `ms` each (the test ends them with `finish`). */
  function pacer() {
    const started: Job[] = [];
    let current: string | null = null;
    const p = new LivePacer<Job>((job) => started.push(job), () => current);
    const finish = (ms: number) => {
      current = started[started.length - 1].key;
      vi.advanceTimersByTime(ms);
      return p.done(ms);
    };
    return { p, started, finish };
  }
  const job = (n: number, live: boolean): Job => ({ key: `k${n}`, live, n });

  it("pauses 3 × the calculation time, at most 3 s", () => {
    expect(livePause(100)).toBe(300);
    expect(livePause(5000)).toBe(LIVE_PAUSE_MAX_MS);
    expect(livePause(-1)).toBe(0);
  });

  it("starts a live update after the pause, with the newest bars", () => {
    const { p, started, finish } = pacer();
    p.request(job(1, false));
    expect(started.map((j) => j.n)).toEqual([1]);
    expect(finish(100)).toBe(false);
    p.request(job(2, true));
    p.request(job(3, true));
    expect(started.map((j) => j.n)).toEqual([1]);
    vi.advanceTimersByTime(299);
    expect(started.map((j) => j.n)).toEqual([1]);
    vi.advanceTimersByTime(1);
    expect(started.map((j) => j.n)).toEqual([1, 3]);
  });

  it("queues behind a running calculation and starts a live update waiting for the pause after it", () => {
    const { p, started, finish } = pacer();
    p.request(job(1, false));
    p.request(job(2, true));
    // The live update came during the run: it waits for the run's pause.
    expect(finish(200)).toBe(false);
    expect(started).toHaveLength(1);
    vi.advanceTimersByTime(600);
    expect(started.map((j) => j.n)).toEqual([1, 2]);
  });

  it("calculates a change that is not a live update at once, also during the pause", () => {
    const { p, started, finish } = pacer();
    p.request(job(1, false));
    finish(1000);
    p.request(job(2, true));
    p.request(job(3, false));
    expect(started.map((j) => j.n)).toEqual([1, 3]);
    // The live update waiting before it is not run after it.
    finish(10);
    vi.advanceTimersByTime(5000);
    expect(started.map((j) => j.n)).toEqual([1, 3]);
  });

  it("starts the next one at once after a run when it is not a live update", () => {
    const { p, started, finish } = pacer();
    p.request(job(1, false));
    p.request(job(2, false));
    expect(finish(1000)).toBe(true);
    expect(started.map((j) => j.n)).toEqual([1, 2]);
  });

  it("does not run a queued job for the key of the result the study has", () => {
    const { p, started, finish } = pacer();
    p.request(job(1, false));
    p.request({ key: "k1", live: true, n: 9 });
    expect(finish(10)).toBe(false);
    vi.advanceTimersByTime(100);
    expect(started).toHaveLength(1);
  });

  it("tells a live update from another change", () => {
    const shape = { context: "AAPL|5|{}", n: 100, first: 1 };
    expect(isLiveUpdate(null, shape)).toBe(false);
    expect(isLiveUpdate(shape, { ...shape })).toBe(true);
    expect(isLiveUpdate(shape, { ...shape, n: 101 })).toBe(true);
    // A page of history, another symbol or inputs.
    expect(isLiveUpdate(shape, { ...shape, n: 150, first: 0 })).toBe(false);
    expect(isLiveUpdate(shape, { ...shape, n: 102 })).toBe(false);
    expect(isLiveUpdate(shape, { ...shape, context: "MSFT|5|{}" })).toBe(false);
  });
});
