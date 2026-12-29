/**
 * The script engine's pool of workers (#448): a study's runs stay on one worker, a script compiled once is compiled
 * on another worker before it runs there, and a script that does not end stops only its own worker — the other
 * workers keep their compiled scripts and runs, the requests behind it run again on a new worker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWorkers } from "../../../data/__tests__/fake-worker";

type Msg = { id: number; type: string; scriptId: string; live?: { key: string; from: number } };

vi.mock("../oakscript-worker?worker&url", () => ({ default: "oakscript-worker.js" }));

/** The workers: each answers after DELAY ms; a run of script "loop" never ends (nor anything posted after it). */
const DELAY = 1;
const fake = fakeWorkers<Msg>((worker) => {
  let hung = false;
  return (msg) => {
    if (hung) return;
    if (msg.type === "run" && msg.scriptId === "loop") {
      hung = true;
      return;
    }
    setTimeout(() => {
      if (worker.terminated) return;
      worker.reply(
        msg.type === "compile"
          ? { id: msg.id, type: "compile", ok: true, meta: { title: msg.scriptId, overlay: true } }
          : { id: msg.id, type: "run", ok: true, result: { plots: {}, worker: worker.index }, ...(msg.live ? { live: { id: msg.id, delta: false, fullRunReason: null } } : {}) },
      );
    }, DELAY);
  };
});

import { OakEngine, OakEngineError } from "../engine";

const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ time: i * 60, open: 1, high: 1, low: 1, close: 1 + i }));
const compiles = (w: { posted: Msg[] }, scriptId: string) => w.posted.filter((m) => m.type === "compile" && m.scriptId === scriptId).length;
const workerOf = (r: { result: unknown }) => (r.result as { worker: number }).worker;

describe("script engine pool", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fake.workers.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  async function settled<T>(p: Promise<T>, ms = 10): Promise<T> {
    await vi.advanceTimersByTimeAsync(ms);
    return p;
  }

  it("keeps a study's runs on one worker and compiles a script on a second worker before it runs there", async () => {
    const engine = new OakEngine(2);
    await settled(engine.compile("s1", "source"));
    expect(fake.workers).toHaveLength(1);
    // A busy worker: the second study goes to a new one, which compiles the script first.
    const a = engine.update("chart|a", "s1", bars(10));
    const b = engine.update("chart|b", "s1", bars(10));
    const [ra, rb] = await settled(Promise.all([a, b]));
    expect(workerOf(ra)).toBe(0);
    expect(workerOf(rb)).toBe(1);
    expect(compiles(fake.workers[0], "s1")).toBe(1);
    expect(compiles(fake.workers[1], "s1")).toBe(1);
    // A live update goes to the worker that has the study's bars: the changed bars only.
    const again = await settled(engine.update("chart|b", "s1", bars(11)));
    expect(workerOf(again)).toBe(1);
    expect(fake.workers[1].posted[fake.workers[1].posted.length - 1]?.live?.from).toBe(10);
    // Compiled again (saved in the editor): each worker takes the new source before its next run.
    await settled(engine.compile("s1", "source 2"));
    await settled(Promise.all([engine.update("chart|a", "s1", bars(11)), engine.update("chart|b", "s1", bars(12))]));
    expect(compiles(fake.workers[0], "s1") + compiles(fake.workers[1], "s1")).toBe(4);
  });

  it("stops only the worker of a script that does not end", async () => {
    const engine = new OakEngine(2);
    await settled(engine.compile("s1", "source"));
    await settled(engine.compile("loop", "while (true) {}"));
    // The study of s1 on worker 0; the endless script on worker 1 (worker 0 busy when it is asked).
    const first = engine.update("chart|a", "s1", bars(10));
    const looping = engine.update("chart|loop", "loop", bars(10));
    const failed = looping.catch((err: unknown) => err);
    expect(workerOf(await settled(first))).toBe(0);
    await vi.advanceTimersByTimeAsync(6000);
    const err = await failed;
    expect(err).toBeInstanceOf(OakEngineError);
    expect((err as OakEngineError).fatal).toBe(true);
    expect(fake.workers[1].terminated).toBe(true);
    expect(fake.workers[0].terminated).toBe(false);
    // The study on worker 0 keeps its compiled script and its bars: a live update, nothing compiled again.
    const next = await settled(engine.update("chart|a", "s1", bars(11)));
    expect(workerOf(next)).toBe(0);
    expect(compiles(fake.workers[0], "s1")).toBe(1);
    expect(fake.workers[0].posted[fake.workers[0].posted.length - 1]?.live?.from).toBe(10);
  });

  it("runs the requests behind a script that does not end again on a new worker", async () => {
    const engine = new OakEngine(1);
    await settled(engine.compile("s1", "source"));
    await settled(engine.compile("loop", "while (true) {}"));
    const looping = engine.update("chart|loop", "loop", bars(10)).catch((err: unknown) => err);
    const behind = engine.update("chart|a", "s1", bars(10));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await looping).toBeInstanceOf(OakEngineError);
    const out = await settled(behind);
    expect(workerOf(out)).toBe(1);
    // The new worker compiled the script before running it, on all its bars.
    expect(fake.workers[1].posted.map((m) => m.type)).toEqual(["compile", "run"]);
    expect(fake.workers[1].posted[1].live?.from).toBe(0);
  });
});
