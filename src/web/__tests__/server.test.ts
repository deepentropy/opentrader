import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rules = vi.hoisted(() => ({ enabled: [] as unknown[] }));
const emitAppEvent = vi.hoisted(() => vi.fn());
vi.mock("../../data/alert-store", () => ({ alertStore: { enabledRules: () => rules.enabled } }));
vi.mock("../../data/app-events", () => ({ emitAppEvent }));

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: () => void;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  open() {
    this.onopen?.();
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}

const TEN_MINUTES = 10 * 60_000;
let hidden = false;
let posted: string[] = [];
let page: EventTarget & { hidden?: boolean };

function setHidden(value: boolean) {
  hidden = value;
  page.dispatchEvent(new Event("visibilitychange"));
}

/** Lets the module's dynamic imports and promise chains finish. */
const flush = () => vi.advanceTimersByTimeAsync(50);

async function connectedTab() {
  const server = await import("../server");
  const call = server.call("set_watchlist_subscription", { symbols: ["AAPL"] });
  FakeSocket.all[0].open();
  await call;
  posted = [];
  return server;
}

describe("a tab left in the background", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    FakeSocket.all = [];
    rules.enabled = [];
    hidden = false;
    posted = [];
    emitAppEvent.mockClear();
    page = new EventTarget();
    Object.defineProperty(page, "hidden", { get: () => hidden });
    vi.stubGlobal("document", page);
    vi.stubGlobal("location", { origin: "http://demo.test" });
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        posted.push(String(url).split("/").pop()!);
        return new Response("null", { status: 200 });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps its connection for the first ten minutes hidden", async () => {
    await connectedTab();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1000);
    expect(FakeSocket.all[0].closed).toBe(false);
  });

  it("lets go after ten minutes hidden, without reconnecting", async () => {
    await connectedTab();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1000);
    expect(FakeSocket.all[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("stays connected when shown again before the ten minutes", async () => {
    await connectedTab();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES / 2);
    setHidden(false);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(FakeSocket.all[0].closed).toBe(false);
    expect(emitAppEvent).not.toHaveBeenCalled();
  });

  it("back in view: connects, subscribes again and reloads the charts", async () => {
    await connectedTab();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1000);
    setHidden(false);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].open();
    await flush();
    expect(posted).toEqual(["set_watchlist_subscription"]);
    expect(emitAppEvent).toHaveBeenCalledWith("chart-reload-data");
  });

  it("a subscription asked while paused goes out on return", async () => {
    const server = await connectedTab();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1000);
    const pending = server.call("set_chart_subscription", { pane: "0", symbol: "MSFT" });
    await flush();
    expect(posted).toEqual([]);
    expect(FakeSocket.all).toHaveLength(1);
    setHidden(false);
    FakeSocket.all[1].open();
    await pending;
    await flush();
    expect(posted).toContain("set_chart_subscription");
  });

  it("stays connected while an alert is active, and pauses once none is", async () => {
    rules.enabled = [{ id: "a" }];
    await connectedTab();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES + 1000);
    expect(FakeSocket.all[0].closed).toBe(false);
    rules.enabled = [];
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(FakeSocket.all[0].closed).toBe(true);
  });
});

describe("a history window longer than one answer", () => {
  const ARGS = { symbol: "NASDAQ:AAPL", timespan: "second", mult: 10, beforeSec: 1000, spanDays: 80, adjusted: true };
  let asked: { beforeSec: number; spanDays: number }[];

  /** The server's answers in turn: the bars' times and what is left of the window. */
  async function serverWith(answers: { bars: number[] | string; rest?: string; status?: number }[]) {
    vi.resetModules();
    asked = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const { beforeSec, spanDays } = JSON.parse(init.body);
        asked.push({ beforeSec, spanDays });
        const a = answers.shift()!;
        const body = typeof a.bars === "string" ? a.bars : a.bars.map((time) => ({ time }));
        return new Response(JSON.stringify(body), { status: a.status ?? 200, headers: a.rest ? { "x-opentrader-rest": a.rest } : {} });
      }),
    );
    return import("../server");
  }

  afterEach(() => vi.unstubAllGlobals());

  it("is asked in parts and given whole, oldest first, across a part without bars", async () => {
    const server = await serverWith([{ bars: [800, 900], rest: "700,46" }, { bars: [], rest: "400,12" }, { bars: [100, 200] }]);
    const bars = await server.call("get_aggregates_before", ARGS);
    expect(bars).toEqual([100, 200, 800, 900].map((time) => ({ time })));
    expect(asked).toEqual([{ beforeSec: 1000, spanDays: 80 }, { beforeSec: 700, spanDays: 46 }, { beforeSec: 400, spanDays: 12 }]);
  });

  it("fails when a part fails: no window with a hole", async () => {
    const busy = "too many history requests, try again in a moment (RATE_LIMITED)";
    const server = await serverWith([{ bars: [800], rest: "700,46" }, { bars: busy, status: 429 }]);
    await expect(server.call("get_aggregates_before", ARGS)).rejects.toBe(busy);
    const { isTransientError } = await import("../../data/connection");
    expect(isTransientError(busy)).toBe(true);
  });

  it("does not turn in circles", async () => {
    const server = await serverWith([{ bars: [800], rest: "1000,46" }]);
    await expect(server.call("get_aggregates_before", ARGS)).rejects.toContain("not older");
  });
});
