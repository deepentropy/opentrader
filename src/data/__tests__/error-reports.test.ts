import { beforeEach, describe, expect, it } from "vitest";
import {
  cleanText, controlName, keyName, noteActionForTest, recentActions, reportError, reportUnorderedBars, reportUnorderedData, reportWorkerError, reportWorkerLoad,
  resetErrorReports, startErrorReports,
} from "../error-reports";

type Sent = { event: string; props: Record<string, string | number> };

function collect(): Sent[] {
  const sent: Sent[] = [];
  startErrorReports((event, props) => sent.push({ event, props }));
  return sent;
}

describe("error reports", () => {
  beforeEach(() => resetErrorReports());

  it("removes quoted text, e-mail addresses, folders and address paths", () => {
    expect(cleanText(`Unknown symbol "AAPL" in 'My list'`)).toBe(`Unknown symbol "…" in '…'`);
    expect(cleanText("mail me@example.com")).toBe("mail …@…");
    expect(cleanText("cannot open C:\\Users\\jane\\AppData\\layouts.json")).toBe("cannot open …/layouts.json");
    expect(cleanText("cannot open /home/jane/.config/ot/layouts.json")).toBe("cannot open …/layouts.json");
    expect(cleanText("GET https://api.example.com/market/v1/bars/AAPL?token=abc failed")).toBe("GET api.example.com/… failed");
    expect(cleanText("at run (http://tauri.localhost/assets/App-x1y2.js:12:345)")).toBe("at run (App-x1y2.js:12:345)");
  });

  it("keeps the property a TypeError names, not other quoted text", () => {
    expect(cleanText("Cannot read properties of undefined (reading 'time')")).toBe("Cannot read properties of undefined (reading 'time')");
    expect(cleanText("Cannot set properties of null (setting '$v')")).toBe("Cannot set properties of null (setting '$v')");
    expect(cleanText("Cannot read properties of undefined (reading 'My list')")).toBe("Cannot read properties of undefined (reading '…')");
    expect(cleanText("reading 'secret' failed")).toBe("reading '…' failed");
  });

  it("waits for the statistics, then sends each distinct error once", () => {
    // The same error thrown again from the same place.
    const thrown = () => new TypeError("x is undefined");
    reportError("uncaught", thrown());
    const sent = collect();
    expect(sent).toHaveLength(1);
    expect(sent[0].event).toBe("app_error");
    expect(sent[0].props).toMatchObject({ kind: "uncaught", name: "TypeError", message: "x is undefined" });
    reportError("uncaught", thrown());
    expect(sent).toHaveLength(1);
    reportError("rejection", "load failed");
    expect(sent[1].props).toMatchObject({ kind: "rejection", name: "string", message: "load failed" });
  });

  it("keeps the stack's first frames as file names and lines", () => {
    const err = new Error("boom");
    err.stack = "Error: boom\n    at a (http://tauri.localhost/assets/App-1.js:1:2)\n    at b (C:\\Users\\jane\\x\\lib.js:3:4)";
    const sent = collect();
    reportError("uncaught", err);
    expect(sent[0].props.stack).toBe("at a (App-1.js:1:2)\nat b (…/lib.js:3:4)");
  });

  it("keeps the function and file of a macOS / Linux frame", () => {
    const err = new Error("Stale read from <Show>.");
    err.stack = "W@tauri://localhost/assets/index-D1.js:2:9236\n@tauri://localhost/assets/App-2.js:25:102094";
    const sent = collect();
    reportError("uncaught", err);
    expect(sent[0].props.stack).toBe("W@index-D1.js:2:9236\n@App-2.js:25:102094");
  });

  it("keeps a loop's frames once, so the code under the loop is reported", () => {
    const loop = Array.from({ length: 40 }, (_, i) => (i % 2 ? "    at on (http://tauri.localhost/assets/index-B.js:2:8013)" : "    at W (http://tauri.localhost/assets/index-B.js:2:7898)"));
    const err = new RangeError("Maximum call stack size exceeded");
    err.stack = ["RangeError: Maximum call stack size exceeded", ...loop, "    at Object.fn (http://tauri.localhost/assets/App-C.js:215:44524)", ...loop].join("\n");
    const sent = collect();
    reportError("uncaught", err);
    expect(sent[0].props.stack).toBe("at W (index-B.js:2:7898)\nat on (index-B.js:2:8013)\nat Object.fn (App-C.js:215:44524)");
  });

  it("ignores browser noise and extensions, and stops at the cap", () => {
    const sent = collect();
    reportError("uncaught", "ResizeObserver loop completed with undelivered notifications.");
    reportError("uncaught", new Error("ext"), { source: "chrome-extension://abc/content.js" });
    expect(sent).toHaveLength(0);
    for (let i = 0; i < 30; i++) reportError("uncaught", new Error(`e${i}`));
    expect(sent).toHaveLength(20);
  });

  it("reports a crashed worker with where it ran", () => {
    const sent = collect();
    reportWorkerError("backtest", { message: "Uncaught RangeError: Maximum call stack size exceeded", filename: "http://tauri.localhost/assets/worker-9.js", lineno: 7, colno: 9 } as unknown as Event);
    expect(sent[0].props).toMatchObject({ kind: "worker", where: "backtest", source: "worker-9.js", line: 7, column: 9 });
  });

  it("reports an empty worker error event as a worker that did not start (#362)", () => {
    const sent = collect();
    reportWorkerError("study", new Event("error"));
    expect(sent[0].props).toMatchObject({ kind: "worker_load", name: "WorkerLoadError", message: "worker failed to start (unknown)", where: "study" });
  });

  it("names the script of a worker that did not start, and each attempt once", () => {
    const sent = collect();
    reportWorkerLoad("study", "https://demo.example.com/assets/worker-tK41tuzE.js", "network", 1);
    reportWorkerLoad("study", "https://demo.example.com/assets/worker-tK41tuzE.js", "network", 1);
    reportWorkerLoad("study", "https://demo.example.com/assets/worker-tK41tuzE.js", "network", 2);
    expect(sent).toHaveLength(2);
    expect(sent[0].props).toMatchObject({ kind: "worker_load", message: "worker failed to start (network)", source: "worker-tK41tuzE.js", attempt: 1 });
    expect(sent[1].props.attempt).toBe(2);
  });

  it("sends a study's points out of time order once per study and output (#360)", () => {
    const sent = collect();
    const info = { output: "vol", seriesType: "Histogram", points: 6000, dropped: 1, index: 5999, time: 1700000060, previous: 1700000060 };
    reportUnorderedData("volume", info, true);
    reportUnorderedData("volume", { ...info, dropped: 2 }, true);
    reportUnorderedData("volume", { ...info, output: "vol_ma", seriesType: "Line" }, false);
    expect(sent).toHaveLength(2);
    expect(sent[0].props).toMatchObject({ kind: "study_data", name: "UnorderedData", message: "Histogram points out of time order", where: "study volume", output: "vol", points: 6000, dropped: 1, index: 5999, live: 1 });
    expect(sent[1].props).toMatchObject({ output: "vol_ma", live: 0 });
  });

  it("sends a chart's bars out of time order once per chart type", () => {
    const sent = collect();
    const info = { points: 900, dropped: 1, index: 899, time: 1700000000, previous: 1700000000 };
    reportUnorderedBars("candle", info);
    reportUnorderedBars("candle", { ...info, index: 5 });
    reportUnorderedBars("line", info);
    expect(sent).toHaveLength(2);
    expect(sent[0].props).toMatchObject({ kind: "chart_data", name: "UnorderedData", message: "bars out of time order", where: "chart candle", dropped: 1 });
  });

  it("names only the keys that act, never what is typed", () => {
    const key = (k: Partial<KeyboardEvent>) => keyName({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...k } as KeyboardEvent);
    expect(key({ key: "a" })).toBe("type");
    expect(key({ key: "A", shiftKey: true })).toBe("type");
    expect(key({ key: "Escape" })).toBe("Escape");
    expect(key({ key: "z", ctrlKey: true })).toBe("Ctrl+Z");
    expect(key({ key: "Delete", shiftKey: true })).toBe("Shift+Delete");
  });

  it("adds the last actions to an uncaught error, not to its identity", () => {
    const overflow = () => new RangeError("Maximum call stack size exceeded");
    const sent = collect();
    noteActionForTest("press Add symbol");
    noteActionForTest("key Escape");
    const now = performance.now();
    expect(recentActions(now + 3000)).toBe("3s press Add symbol; 3s key Escape");
    reportError("uncaught", overflow());
    expect(String(sent[0].props.recent)).toMatch(/^\d+s press Add symbol; \d+s key Escape$/);
    // The same error after more actions is the same report.
    noteActionForTest("press chart");
    reportError("uncaught", overflow());
    expect(sent).toHaveLength(1);
    // A study's data report carries no actions.
    reportUnorderedBars("candle", { points: 2, dropped: 0, index: 1, time: 1, previous: 2 });
    expect(sent[1].props.recent).toBeUndefined();
  });

  it("names a control by its interface name, else its tag", () => {
    // Elements reduced to what is read: the nearest named ancestor and the tag.
    const el = (tagName: string, named: Record<string, string> | null) =>
      ({ tagName, closest: () => (named ? { getAttribute: (a: string) => named[a] ?? null } : null) }) as unknown as Element;
    expect(controlName(el("SPAN", { "aria-label": "Add symbol" }))).toBe("Add symbol");
    expect(controlName(el("I", { "data-name": "watchlist", "aria-label": "List" }))).toBe("watchlist");
    expect(controlName(el("P", null))).toBe("p");
    expect(controlName(el("CANVAS", null))).toBe("chart");
    expect(controlName(null)).toBe("page");
  });
});
