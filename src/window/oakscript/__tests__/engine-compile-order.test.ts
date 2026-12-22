/**
 * Compilations of one script asked one after the other can be answered in another order: one waits behind a long run
 * on its worker while the next is made on an idle one. The runs of the script run the one asked last that compiled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Msg = { id: number; type: string; scriptId: string; source?: string; bars?: unknown[] };

/** Workers that work as a worker does: one message at a time, in order. A compile takes 1 ms; a run takes 1 ms per
 *  bar. Each remembers the source it compiled last and answers a run with it. */
const fake = vi.hoisted(() => ({ workers: [] as { index: number; posted: Msg[] }[] }));
vi.mock("../oakscript-worker?worker&url", () => ({ default: "oakscript-worker.js" }));
vi.stubGlobal(
  "Worker",
  class {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    private readonly me = { index: fake.workers.length, posted: [] as Msg[] };
    private freeAt = 0;
    private compiled = new Map<string, string>();
    constructor() {
      fake.workers.push(this.me);
    }
    postMessage(msg: Msg) {
      this.me.posted.push(msg);
      const cost = msg.type === "compile" ? 1 : (msg.bars?.length ?? 1);
      const start = Math.max(Date.now(), this.freeAt);
      this.freeAt = start + cost;
      setTimeout(() => {
        if (msg.type === "compile") {
          // A source that does not compile leaves the one before.
          const ok = !msg.source?.startsWith("bad");
          if (ok) this.compiled.set(msg.scriptId, msg.source ?? "");
          this.onmessage?.({ data: { id: msg.id, type: "compile", ...(ok ? { ok, meta: { title: msg.source, overlay: true } } : { ok, error: { message: "bad" } }) } });
        } else {
          this.onmessage?.({ data: { id: msg.id, type: "run", ok: true, result: { ranSource: this.compiled.get(msg.scriptId) } } });
        }
      }, this.freeAt - Date.now());
    }
    terminate() {}
  },
);

import { OakEngine } from "../engine";

const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ time: i * 60, open: 1, high: 1, low: 1, close: 1 + i }));

describe("script engine: two compilations of one script in flight", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fake.workers.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  /** "v1" on two charts, a long calculation on worker 0; `older` is asked and waits behind it, then `newer` is
   *  compiled on worker 1; the long run ends, then `older` is answered. */
  async function overtaken(older: string, newer: string) {
    const engine = new OakEngine(2);
    const first = engine.compile("s1", "v1");
    await vi.advanceTimersByTimeAsync(5);
    await first;
    const long = engine.run("s1", bars(3000));
    await vi.advanceTimersByTimeAsync(5);
    const short = engine.run("s1", bars(50));
    await vi.advanceTimersByTimeAsync(5);
    expect(fake.workers).toHaveLength(2);
    const settle = (p: Promise<{ title?: string }>) => p.then((m) => m.title, (e: Error) => `error: ${e.message}`);
    const a = settle(engine.compile("s1", older));
    await vi.advanceTimersByTimeAsync(100);
    await short;
    const b = settle(engine.compile("s1", newer));
    await vi.advanceTimersByTimeAsync(10);
    const newerAnswer = await b;
    await vi.advanceTimersByTimeAsync(4000);
    await long;
    const olderAnswer = await a;
    // What the next calculations run, on both workers.
    const runs = [engine.run("s1", bars(10)), engine.run("s1", bars(10))];
    await vi.advanceTimersByTimeAsync(100);
    const ran = (await Promise.all(runs)).map((r) => (r as { ranSource: string }).ranSource);
    return { engine, olderAnswer, newerAnswer, ran };
  }

  it("runs the source asked last, not the one answered last, and gives its meta to both", async () => {
    const r = await overtaken("v2", "v3");
    expect(r.ran).toEqual(["v3", "v3"]);
    expect([r.olderAnswer, r.newerAnswer]).toEqual(["v3", "v3"]);
    expect(r.engine.runsSource("s1", "v3")).toBe(true);
    expect(r.engine.runsSource("s1", "v2")).toBe(false);
  });

  it("an older one that fails late leaves the newer one", async () => {
    const r = await overtaken("bad v2", "v3");
    expect(r.ran).toEqual(["v3", "v3"]);
    expect([r.olderAnswer, r.newerAnswer]).toEqual(["error: bad", "v3"]);
  });

  it("an older one that compiles after the newer failed is the one that runs", async () => {
    const r = await overtaken("v2", "bad v3");
    expect(r.ran).toEqual(["v2", "v2"]);
    expect([r.olderAnswer, r.newerAnswer]).toEqual(["v2", "error: bad"]);
  });

  it("an older one asked again after its worker was stopped does not come back over the newer one", async () => {
    const engine = new OakEngine(2);
    const first = engine.compile("s1", "v1");
    await vi.advanceTimersByTimeAsync(5);
    await first;
    // Worker 0 is stopped by the watchdog after 5 s; worker 1 ends its run.
    const endless = engine.run("s1", bars(9000)).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(5);
    const short = engine.run("s1", bars(50));
    await vi.advanceTimersByTimeAsync(5);
    const older = engine.compile("s1", "v2");
    await vi.advanceTimersByTimeAsync(100);
    await short;
    const newer = engine.compile("s1", "v3");
    await vi.advanceTimersByTimeAsync(10);
    await newer;
    await vi.advanceTimersByTimeAsync(6000);
    expect(await endless).toMatch(/Timed out/);
    expect((await older).title).toBe("v3");
    const next = engine.run("s1", bars(10));
    await vi.advanceTimersByTimeAsync(100);
    expect(((await next) as { ranSource: string }).ranSource).toBe("v3");
  });
});
