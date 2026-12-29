/**
 * The window's side of the study workers: which worker takes a job, and what the jobs of a worker that is ended get
 * (the one that took too long fails, the others of that worker are asked again; a crash fails them all).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWorkers } from "../../../../data/__tests__/fake-worker";
import type { StudyJob, StudyReply } from "../study-worker-types";

vi.mock("../../../../backtester/worker?worker&url", () => ({ default: "worker.js" }));
vi.mock("../../../../data/error-reports", () => ({ reportWorkerError: () => {}, reportWorkerLoad: () => {} }));

/** The workers answer nothing: the tests reply by hand. */
const fake = fakeWorkers<StudyJob>();

type Host = typeof import("../study-worker-host");
type Answer = { reply: StudyReply; slot: number };

const job = (study: string): Omit<StudyJob, "id" | "kind"> => ({
  entryId: "sma",
  study,
  base: null,
  prev: null,
  bars: [],
  barsFrom: 0,
  restamp: false,
  inputs: {},
  ctx: {},
  accessors: [],
  data: {},
  sources: {},
});

/** What `p` resolved with so far. */
function watch(p: Promise<Answer>): { answer?: Answer } {
  const seen: { answer?: Answer } = {};
  void p.then((answer) => (seen.answer = answer));
  return seen;
}

const studies = () => fake.workers.map((w) => w.posted.map((m) => m.study));

describe("study worker host", () => {
  let calculateInWorker: Host["calculateInWorker"];

  beforeEach(async () => {
    vi.useFakeTimers();
    fake.workers.length = 0;
    // Twelve cores: a pool of three. The host is loaded anew, with no worker started and its job ids from 1.
    vi.stubGlobal("navigator", { hardwareConcurrency: 12 });
    vi.resetModules();
    ({ calculateInWorker } = await import("../study-worker-host"));
  });
  afterEach(() => vi.useRealTimers());

  it("gives a job to the worker with the fewest jobs waiting, the first of them when several have as few", async () => {
    const a = watch(calculateInWorker(job("a")));
    const b = watch(calculateInWorker(job("b")));
    const c = watch(calculateInWorker(job("c")));
    // Each of the three has one: the first takes the next.
    const d = watch(calculateInWorker(job("d")));
    expect(studies()).toEqual([["a", "d"], ["b"], ["c"]]);
    expect(fake.workers[0].posted[0]).toEqual({ ...job("a"), id: 1, kind: "study" });

    const reply: StudyReply = { id: 2, result: { plots: {} }, missing: [], ms: 3 };
    fake.workers[1].reply(reply);
    await vi.advanceTimersByTimeAsync(0);
    expect(b.answer).toEqual({ reply, slot: 1 });
    // The second worker has none waiting now.
    void calculateInWorker(job("e"));
    expect(studies()).toEqual([["a", "d"], ["b", "e"], ["c"]]);

    // The workers started in the order of their places in the pool.
    fake.workers[0].reply({ id: 1, missing: [], ms: 1 });
    fake.workers[2].reply({ id: 3, missing: [], ms: 1 });
    fake.workers[0].reply({ id: 4, missing: [], ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect([a, c, d].map((seen) => seen.answer?.slot)).toEqual([0, 2, 0]);
  });

  it("starts a worker only when the ones started are busy", async () => {
    void calculateInWorker(job("a"));
    fake.workers[0].reply({ id: 1, missing: [], ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    void calculateInWorker(job("b"));
    expect(studies()).toEqual([["a", "b"]]);
  });

  it("keeps a study on the worker it names, however busy, and takes the least busy when the pool has no such worker", async () => {
    void calculateInWorker(job("a"), 1);
    const b = watch(calculateInWorker(job("b"), 1));
    expect(studies()).toEqual([["a", "b"]]);
    fake.workers[0].reply({ id: 2, missing: [], ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(b.answer?.slot).toBe(1);

    // A pool of three has no worker 7: the first one, not started yet, has the fewest jobs.
    const c = watch(calculateInWorker(job("c"), 7));
    expect(studies()).toEqual([["a", "b"], ["c"]]);
    fake.workers[1].reply({ id: 3, missing: [], ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.answer?.slot).toBe(0);
  });

  it("ends the worker of a job that takes too long: that job fails, the others of the worker are asked again", async () => {
    const slow = watch(calculateInWorker(job("slow"), 0));
    await vi.advanceTimersByTimeAsync(1000);
    const behind = watch(calculateInWorker(job("behind"), 0));
    const elsewhere = watch(calculateInWorker(job("elsewhere"), 1));
    await vi.advanceTimersByTimeAsync(118_999);
    expect(slow.answer).toBeUndefined();
    expect(fake.workers[0].terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(slow.answer).toEqual({ reply: { id: 1, error: "The calculation took too long.", missing: [], ms: 0 }, slot: 0 });
    expect(behind.answer).toEqual({ reply: { id: 2, retry: true, missing: [], ms: 0 }, slot: 0 });
    expect(fake.workers[0].terminated).toBe(true);
    // The other worker keeps its job.
    expect(elsewhere.answer).toBeUndefined();
    expect(fake.workers[1].terminated).toBe(false);
    const reply: StudyReply = { id: 3, result: { plots: {} }, missing: [], ms: 5 };
    fake.workers[1].reply(reply);
    await vi.advanceTimersByTimeAsync(0);
    expect(elsewhere.answer).toEqual({ reply, slot: 1 });

    // The next job of that place starts a new worker; the deadline of the job asked again went with the old one.
    void calculateInWorker(job("next"), 0);
    expect(fake.workers).toHaveLength(3);
    expect(fake.workers[2].posted.map((m) => m.study)).toEqual(["next"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.workers[1].terminated).toBe(false);
    expect(fake.workers[2].terminated).toBe(false);
  });

  it("fails every job of a worker that crashes, and starts a new worker for the next job", async () => {
    const a = watch(calculateInWorker(job("a"), 0));
    const b = watch(calculateInWorker(job("b"), 0));
    const elsewhere = watch(calculateInWorker(job("elsewhere"), 1));
    fake.workers[0].crash();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.answer).toEqual({ reply: { id: 1, error: "The calculation stopped.", missing: [], ms: 0 }, slot: 0 });
    expect(b.answer).toEqual({ reply: { id: 2, error: "The calculation stopped.", missing: [], ms: 0 }, slot: 0 });
    expect(fake.workers[0].terminated).toBe(true);
    expect(elsewhere.answer).toBeUndefined();

    void calculateInWorker(job("next"), 0);
    expect(fake.workers).toHaveLength(3);
    expect(fake.workers[2].posted.map((m) => m.study)).toEqual(["next"]);
  });

  it("leaves a job waiting when a reply is not its own", async () => {
    const a = watch(calculateInWorker(job("a")));
    fake.workers[0].reply({ id: 99, missing: [], ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(a.answer).toBeUndefined();
    fake.workers[0].reply({ id: 1, missing: [], ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(a.answer?.reply.id).toBe(1);
  });
});
