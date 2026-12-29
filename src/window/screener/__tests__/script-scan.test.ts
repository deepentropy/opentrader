import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptRow } from "../../../data/script-screen";
import type { ScanEvents } from "../../../data/script-screener";
import { createScriptScan, type ScanJob } from "../script-scan";

/*
 * The scan's state machine on a fake runner: the test holds the runner's events and decides when a symbol is done
 * and when the scan ends.
 */

const row = (symbol: string, value = 1): ScriptRow => ({ symbol, cells: { "out:plot0": { value } } });

/** A runner the test drives: `events` once started, `end()` to finish it. */
function fakeRunner() {
  let events: ScanEvents | undefined;
  let finish: (() => void) | undefined;
  let fail: ((e: Error) => void) | undefined;
  return {
    run: (ev: ScanEvents) => {
      events = ev;
      return new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    },
    get events() {
      return events!;
    },
    end: () => finish!(),
    fail: (e: Error) => fail!(e),
  };
}

const job = (runner: { run: ScanJob["run"] }, symbols: string[], key = "k1"): ScanJob => ({ symbols, key, run: runner.run });

beforeEach(() => {
  vi.useFakeTimers();
  // The module's timers are the window's.
  vi.stubGlobal("window", globalThis);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createScriptScan", () => {
  it("starts empty: no results, no notice, nothing to rescan", () => {
    const scan = createScriptScan();
    expect(scan.results().size).toBe(0);
    expect(scan.scanning()).toBe(false);
    expect(scan.progress()).toEqual({ done: 0, total: 0 });
    expect(scan.toast()).toBeNull();
    expect(scan.resultsKey()).toBeNull();
    expect(scan.marks()).toEqual([]);
  });

  it("a scan started is running, with its total and its key, before any row", () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    void scan.start(job(runner, ["A", "B", "C"], "key-1"));
    expect(scan.scanning()).toBe(true);
    expect(scan.progress()).toEqual({ done: 0, total: 3 });
    expect(scan.resultsKey()).toBe("key-1");
    expect(runner.events.wanted()).toBe(true);
  });

  it("rows are taken together every 100 ms, not one by one", () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    void scan.start(job(runner, ["A", "B", "C"]));
    runner.events.onRow(row("A"));
    runner.events.onRow(row("B"));
    expect(scan.results().size).toBe(0);
    vi.advanceTimersByTime(99);
    expect(scan.results().size).toBe(0);
    vi.advanceTimersByTime(1);
    expect([...scan.results().keys()]).toEqual(["A", "B"]);
    expect(scan.progress()).toEqual({ done: 2, total: 3 });
    // The next rows wait for their own step.
    runner.events.onRow(row("C"));
    expect(scan.results().size).toBe(2);
    vi.advanceTimersByTime(100);
    expect(scan.results().size).toBe(3);
    expect(scan.progress()).toEqual({ done: 3, total: 3 });
  });

  it("each step gives a new map: the table sees the change", () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    void scan.start(job(runner, ["A", "B"]));
    runner.events.onRow(row("A"));
    vi.advanceTimersByTime(100);
    const first = scan.results();
    runner.events.onRow(row("B"));
    vi.advanceTimersByTime(100);
    expect(scan.results()).not.toBe(first);
    expect(first.size).toBe(1);
  });

  it("the end takes the rows still waiting at once and says the scan is completed, for 3 seconds", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A", "B"]));
    runner.events.onRow(row("A"));
    runner.events.onRow(row("B"));
    runner.end();
    await done;
    expect(scan.results().size).toBe(2);
    expect(scan.progress()).toEqual({ done: 2, total: 2 });
    expect(scan.scanning()).toBe(false);
    expect(scan.toast()).toBe("done");
    vi.advanceTimersByTime(2999);
    expect(scan.toast()).toBe("done");
    vi.advanceTimersByTime(1);
    expect(scan.toast()).toBeNull();
  });

  it("a runner that fails ends the scan the same way, and the failure reaches the caller", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A", "B"]));
    runner.events.onRow(row("A"));
    runner.fail(new Error("no data"));
    await expect(done).rejects.toThrow("no data");
    expect(scan.results().size).toBe(1);
    expect(scan.scanning()).toBe(false);
    expect(scan.toast()).toBe("done");
  });

  it("Stop: not scanning at once, the runner is no longer wanted, the rows waiting and the later ones are left out", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A", "B", "C"]));
    runner.events.onRow(row("A"));
    vi.advanceTimersByTime(100);
    runner.events.onRow(row("B"));
    scan.stop();
    expect(scan.scanning()).toBe(false);
    expect(runner.events.wanted()).toBe(false);
    vi.advanceTimersByTime(100);
    runner.events.onRow(row("C"));
    vi.advanceTimersByTime(100);
    runner.end();
    await done;
    // The rows shown before Stop stay; there is no "Scan completed".
    expect([...scan.results().keys()]).toEqual(["A"]);
    expect(scan.progress()).toEqual({ done: 1, total: 3 });
    expect(scan.toast()).toBeNull();
  });

  it("a new scan starts from nothing and the stopped one cannot write into it", async () => {
    const scan = createScriptScan();
    const first = fakeRunner();
    const firstDone = scan.start(job(first, ["A", "B"], "k1"));
    first.events.onRow(row("A"));
    vi.advanceTimersByTime(100);
    scan.stop();
    const second = fakeRunner();
    const secondDone = scan.start(job(second, ["X"], "k2"));
    expect(scan.results().size).toBe(0);
    expect(scan.progress()).toEqual({ done: 0, total: 1 });
    expect(scan.resultsKey()).toBe("k2");
    // The first runner is still going: its row and its end change nothing.
    first.events.onRow(row("B"));
    vi.advanceTimersByTime(100);
    first.end();
    await firstDone;
    expect(scan.results().size).toBe(0);
    expect(scan.scanning()).toBe(true);
    second.events.onRow(row("X", 7));
    second.end();
    await secondDone;
    expect([...scan.results().keys()]).toEqual(["X"]);
    expect(scan.results().get("X")?.cells["out:plot0"].value).toBe(7);
  });

  it("the row of a symbol scanned twice is its last one", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A"]));
    runner.events.onRow(row("A", 1));
    runner.events.onRow(row("A", 2));
    runner.end();
    await done;
    expect(scan.results().size).toBe(1);
    expect(scan.results().get("A")?.cells["out:plot0"].value).toBe(2);
  });

  it("marks: each kind met once, as a signal column, forgotten by the next scan", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A"]));
    runner.events.onMark("mark:up", "Up arrow");
    runner.events.onMark("mark:down", "Down arrow");
    runner.events.onMark("mark:up", "Up arrow");
    expect(scan.marks()).toEqual([
      { key: "mark:up", title: "Up arrow", kind: "signal" },
      { key: "mark:down", title: "Down arrow", kind: "signal" },
    ]);
    runner.end();
    await done;
    expect(scan.marks()).toHaveLength(2);
    void scan.start(job(fakeRunner(), ["A"]));
    expect(scan.marks()).toEqual([]);
  });

  it("a new scan takes the notice of the one before away", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A"]));
    runner.end();
    await done;
    expect(scan.toast()).toBe("done");
    void scan.start(job(fakeRunner(), ["A"]));
    expect(scan.toast()).toBeNull();
    // The 3 seconds of the first notice do not close a later one.
    vi.advanceTimersByTime(3000);
    expect(scan.toast()).toBeNull();
  });

  describe("keyChanged", () => {
    const scanned = async (key: string) => {
      const scan = createScriptScan();
      const runner = fakeRunner();
      const done = scan.start(job(runner, ["A"], key));
      runner.events.onRow(row("A"));
      runner.end();
      await done;
      return scan;
    };

    it("asks for nothing before a first scan", () => {
      const scan = createScriptScan();
      scan.keyChanged("k2");
      expect(scan.toast()).toBeNull();
    });

    it("asks for a rescan when the results are another key's, and stops asking when the key comes back", async () => {
      const scan = await scanned("k1");
      scan.keyChanged("k2");
      expect(scan.toast()).toBe("rescan");
      // Unlike "Scan completed", it stays.
      vi.advanceTimersByTime(60_000);
      expect(scan.toast()).toBe("rescan");
      scan.keyChanged("k1");
      expect(scan.toast()).toBeNull();
    });

    it("the same key leaves \"Scan completed\" alone", async () => {
      const scan = await scanned("k1");
      scan.keyChanged("k1");
      expect(scan.toast()).toBe("done");
    });

    it("does not ask while a scan runs", () => {
      const scan = createScriptScan();
      void scan.start(job(fakeRunner(), ["A"], "k1"));
      scan.keyChanged("k2");
      expect(scan.toast()).toBeNull();
    });

    it("the rescan notice closed by hand comes back at the next change only", async () => {
      const scan = await scanned("k1");
      scan.keyChanged("k2");
      scan.showToast(null);
      expect(scan.toast()).toBeNull();
      scan.keyChanged("k3");
      expect(scan.toast()).toBe("rescan");
    });
  });

  it("clear: another indicator drops the scan, its rows, its key, its marks and the notice", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A", "B"], "k1"));
    runner.events.onRow(row("A"));
    runner.events.onMark("mark:up", "Up arrow");
    vi.advanceTimersByTime(100);
    scan.clear();
    expect(scan.scanning()).toBe(false);
    expect(scan.results().size).toBe(0);
    expect(scan.resultsKey()).toBeNull();
    expect(scan.marks()).toEqual([]);
    expect(scan.toast()).toBeNull();
    expect(runner.events.wanted()).toBe(false);
    // The dropped scan ends later: nothing comes back, and a change of key asks for nothing.
    runner.events.onRow(row("B"));
    runner.end();
    await done;
    vi.advanceTimersByTime(100);
    expect(scan.results().size).toBe(0);
    expect(scan.toast()).toBeNull();
    scan.keyChanged("k2");
    expect(scan.toast()).toBeNull();
  });

  it("dispose: the running scan is no longer wanted and writes nothing more", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A"]));
    runner.events.onRow(row("A"));
    scan.dispose();
    expect(runner.events.wanted()).toBe(false);
    vi.advanceTimersByTime(100);
    runner.end();
    await done;
    expect(scan.results().size).toBe(0);
    expect(scan.toast()).toBeNull();
  });

  it("dispose stops the timer of \"Scan completed\"", async () => {
    const scan = createScriptScan();
    const runner = fakeRunner();
    const done = scan.start(job(runner, ["A"]));
    runner.end();
    await done;
    expect(vi.getTimerCount()).toBe(1);
    scan.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
