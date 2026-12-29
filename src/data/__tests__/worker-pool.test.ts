/**
 * The pool of workers the hosts share: workers started when asked for, a deadline per request, and what the requests
 * of a worker are told when it ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWorkers } from "./fake-worker";

vi.mock("../error-reports", () => ({ reportWorkerError: () => {}, reportWorkerLoad: () => {} }));

import { WorkerPool, type EndReason, type PoolSlot } from "../worker-pool";

type Req = { id: number; what: string };
type Res = { id: number; answer: string };
type Held = { place: number; made: number };

/** The workers answer nothing: the tests reply by hand. */
const fake = fakeWorkers<Req>();

describe("worker pool", () => {
  /** What happened, in order: the replies and endings the requests got, and the workers the pool said had ended. */
  let log: string[];
  let made: number;
  let pool: WorkerPool<Req, Res, Held>;

  /** Posts request `what` to the worker at `index`; returns its id. */
  function ask(index: number, what: string, timeoutMs = 1000): number {
    const id = pool.nextId();
    pool.request(
      pool.slot(index),
      { id, what },
      timeoutMs,
      (res) => log.push(`${what}: ${res.answer}`),
      (end) => log.push(`${what}: ${end.why}${end.culprit ? ", culprit" : ""}, ${end.limitMs}`),
    );
    return id;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    fake.workers.length = 0;
    log = [];
    made = 0;
    pool = new WorkerPool<Req, Res, Held>({
      url: "worker.js",
      where: "test",
      size: 3,
      state: (place) => ({ place, made: ++made }),
      ended: (slot: PoolSlot<Res, Held>, why: EndReason) => log.push(`ended ${slot.index}: ${why}`),
    });
  });
  afterEach(() => vi.useRealTimers());

  it("starts the worker of a place when it is first asked for, with what the host keeps with it", () => {
    expect(pool.size).toBe(3);
    expect(pool.started(1)).toBeUndefined();
    expect(fake.workers).toHaveLength(0);
    const slot = pool.slot(1);
    expect(fake.workers).toHaveLength(1);
    expect(slot.index).toBe(1);
    expect(slot.state).toEqual({ place: 1, made: 1 });
    expect(pool.slot(1)).toBe(slot);
    expect(pool.started(1)).toBe(slot);
    expect(fake.workers).toHaveLength(1);
  });

  it("gives a request the reply that has its id, once, and ids that follow each other", () => {
    const a = ask(0, "a");
    const b = ask(0, "b");
    expect([a, b]).toEqual([1, 2]);
    expect(fake.workers[0].posted).toEqual([{ id: 1, what: "a" }, { id: 2, what: "b" }]);
    fake.workers[0].reply({ id: 2, answer: "second" });
    fake.workers[0].reply({ id: 9, answer: "nobody's" });
    fake.workers[0].reply({ id: 2, answer: "again" });
    fake.workers[0].reply({ id: 1, answer: "first" });
    expect(log).toEqual(["b: second", "a: first"]);
  });

  it("finds the place with the fewest requests waiting, the first of them, one not started having none", () => {
    expect(pool.leastPending()).toBe(0);
    ask(0, "a");
    expect(pool.leastPending()).toBe(1);
    ask(1, "b");
    ask(2, "c");
    expect(pool.leastPending()).toBe(0);
    fake.workers[2].reply({ id: 3, answer: "done" });
    expect(pool.leastPending()).toBe(2);
  });

  it("ends the worker of a request past its deadline, and tells its requests in the order they were made which one it was", () => {
    ask(0, "behind", 5000);
    ask(0, "slow", 1000);
    ask(0, "last", 5000);
    ask(1, "elsewhere", 5000);
    const first = pool.slot(0);
    vi.advanceTimersByTime(999);
    expect(log).toEqual([]);
    vi.advanceTimersByTime(1);
    // The host hears of the worker before its requests do.
    expect(log).toEqual(["ended 0: timeout", "behind: timeout, 1000", "slow: timeout, culprit, 1000", "last: timeout, 1000"]);
    expect(fake.workers[0].terminated).toBe(true);
    expect(fake.workers[1].terminated).toBe(false);
    expect(pool.started(0)).toBeUndefined();

    // A new worker for that place, with its own state; the deadlines of the old one's requests went with it.
    const next = pool.slot(0);
    expect(next).not.toBe(first);
    expect(next.state).toEqual({ place: 0, made: 3 });
    expect(fake.workers).toHaveLength(3);
    fake.workers[1].reply({ id: 4, answer: "done" });
    vi.advanceTimersByTime(10_000);
    expect(fake.workers[2].terminated).toBe(false);
    expect(log.slice(4)).toEqual(["elsewhere: done"]);
  });

  it("does not end a worker that replied in time", () => {
    ask(0, "a", 1000);
    vi.advanceTimersByTime(999);
    fake.workers[0].reply({ id: 1, answer: "done" });
    vi.advanceTimersByTime(10_000);
    expect(fake.workers[0].terminated).toBe(false);
    expect(log).toEqual(["a: done"]);
  });

  it("tells every request of a worker that crashes, none being the culprit", () => {
    ask(0, "a");
    ask(0, "b");
    ask(1, "elsewhere");
    fake.workers[0].crash();
    expect(log).toEqual(["ended 0: crash", "a: crash, 0", "b: crash, 0"]);
    expect(fake.workers[0].terminated).toBe(true);
    expect(pool.started(0)).toBeUndefined();
    expect(pool.started(1)).toBeDefined();
  });

  it("stop ends every worker started; the pool starts new ones afterwards", () => {
    ask(0, "a");
    ask(2, "b");
    pool.stop();
    expect(log).toEqual(["ended 0: stopped", "a: stopped, 0", "ended 2: stopped", "b: stopped, 0"]);
    expect(fake.workers.map((w) => w.terminated)).toEqual([true, true]);
    // Nothing started: nothing to end.
    pool.stop();
    expect(log).toHaveLength(4);
    ask(0, "c");
    expect(fake.workers).toHaveLength(3);
    fake.workers[2].reply({ id: 3, answer: "done" });
    expect(log[4]).toBe("c: done");
  });

  it("no longer waits for an abandoned request: its reply is dropped and its deadline ends nothing", () => {
    const a = ask(0, "a", 1000);
    ask(0, "b", 5000);
    pool.abandon(pool.slot(0), a);
    expect(pool.leastPending()).toBe(1);
    fake.workers[0].reply({ id: a, answer: "late" });
    vi.advanceTimersByTime(4999);
    expect(log).toEqual([]);
    expect(fake.workers[0].terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(log).toEqual(["ended 0: timeout", "b: timeout, culprit, 5000"]);
  });
});
