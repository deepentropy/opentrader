import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promiseCache } from "../promise-cache";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => vi.useRealTimers());

/** A load that counts its calls; `fail` makes the next ones reject. */
function loader() {
  const state = { calls: 0, fail: false };
  const load = (value: string) => () => {
    state.calls++;
    return state.fail ? Promise.reject(new Error("failed")) : Promise.resolve(value);
  };
  return { state, load };
}

describe("promiseCache", () => {
  it("shares one request per key, running or answered", async () => {
    const { state, load } = loader();
    const cache = promiseCache<string>();
    const first = cache.get("a", load("A"));
    expect(cache.get("a", load("other"))).toBe(first);
    expect(await first).toBe("A");
    expect(cache.get("a", load("other"))).toBe(first);
    expect(await cache.get("b", load("B"))).toBe("B");
    expect(state.calls).toBe(2);
    expect(cache.keys()).toEqual(["a", "b"]);
  });

  it("keeps an answer for the run without a time, else for that long from when it was asked", async () => {
    const { state, load } = loader();
    const forRun = promiseCache<string>();
    const timed = promiseCache<string>({ ttl: 1000 });
    await forRun.get("a", load("A"));
    await timed.get("a", load("A"));
    vi.advanceTimersByTime(999);
    await timed.get("a", load("A"));
    expect(state.calls).toBe(2);
    vi.advanceTimersByTime(1);
    expect(await timed.get("a", load("A2"))).toBe("A2");
    vi.advanceTimersByTime(86_400_000);
    await forRun.get("a", load("A"));
    expect(state.calls).toBe(3);
  });

  it("drops the answers too old to be given when another key is asked", async () => {
    const { load } = loader();
    const cache = promiseCache<string>({ ttl: 1000 });
    await cache.get("a", load("A"));
    vi.advanceTimersByTime(600);
    await cache.get("b", load("B"));
    vi.advanceTimersByTime(600);
    await cache.get("c", load("C"));
    expect(cache.keys()).toEqual(["b", "c"]);
  });

  it("does not keep a request that failed: the next call asks again", async () => {
    const { state, load } = loader();
    const cache = promiseCache<string>();
    state.fail = true;
    const failed = cache.get("a", load("A"));
    // Everyone who asked while it ran gets the failure.
    expect(cache.get("a", load("A"))).toBe(failed);
    await expect(failed).rejects.toThrow("failed");
    expect(cache.keys()).toEqual([]);
    state.fail = false;
    expect(await cache.get("a", load("A"))).toBe("A");
    expect(state.calls).toBe(2);
  });

  it("a forgotten key is asked again, and its old request failing later leaves the new one", async () => {
    const cache = promiseCache<string>();
    let rejectOld = (_e: Error) => {};
    const old = cache.get("a", () => new Promise<string>((_, reject) => (rejectOld = reject)));
    cache.delete("a");
    const next = cache.get("a", () => Promise.resolve("new"));
    expect(next).not.toBe(old);
    rejectOld(new Error("late"));
    await expect(old).rejects.toThrow("late");
    expect(cache.get("a", () => Promise.resolve("other"))).toBe(next);
  });

  it("over its size, the key asked first leaves; one asked again counts as the newest", async () => {
    const { state, load } = loader();
    const cache = promiseCache<string>({ ttl: 1000, max: 2 });
    await cache.get("a", load("A"));
    vi.advanceTimersByTime(100);
    await cache.get("b", load("B"));
    vi.advanceTimersByTime(100);
    await cache.get("c", load("C"));
    expect(cache.keys()).toEqual(["b", "c"]);
    await cache.get("a", load("A"));
    expect(cache.keys()).toEqual(["c", "a"]);
    expect(state.calls).toBe(4);
  });
});
