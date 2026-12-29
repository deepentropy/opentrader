/*
 * Go to a date or a range of dates (the Go to dialog, the time sync and the linked tabs' time, an interval switch that
 * keeps its date): the pane loads the bars it lacks, then frames the date.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DAY, FIRST, START, chartOf, dailyBars, dayTime, pass, requests, sent, setDateRangeSync, source, startClock, stopClock, time } from "./history-chart";
import type { OHLC } from "../../chart-types";

beforeEach(startClock);
afterEach(stopClock);

/** A chart on the latest bars (288 ten-minute bars), bars 168 to 287 in view. */
function loaded() {
  const c = chartOf();
  c.load();
  return c;
}
/** The Go to dialog's jump: the date centred even in view, the user's own move. */
const dialog = { alignIfVisible: true, driver: true } as const;

describe("Go to a time", () => {
  it("moves nothing when the time is in view (time sync, linked tabs)", async () => {
    const c = loaded();
    await c.cx.goToTime(time(200));
    expect(c.asks).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("centres a time out of view at the current zoom, as a view the pane did not choose: not sent on", async () => {
    setDateRangeSync(true);
    const c = loaded();
    void c.cx.goToTime(time(100));
    await pass(1);
    expect(c.asks).toEqual([{ from: 40, to: 160 }]);
    expect(c.cx.syncGuard).toBe(true);
    await pass(40);
    expect(c.cx.syncGuard).toBe(false);
    expect(sent).toEqual([]);
  });

  it("centres the Go to dialog's date even in view, as the user's own move: sent to the synced panes", async () => {
    setDateRangeSync(true);
    const c = loaded();
    void c.cx.goToTime(time(200), dialog);
    await pass(1);
    expect(c.asks).toEqual([{ from: 140, to: 260 }]);
    expect(c.cx.syncGuard).toBe(false);
    await pass(20);
    expect(sent).toEqual([{ from: time(140), to: time(260), future: 0, sourceId: 1 }]);
  });

  it("takes the first bar at or after the time, or the bar the caller's rule gives", async () => {
    const c = loaded();
    void c.cx.goToTime(time(200) + 60, dialog);
    await pass(1);
    void c.cx.goToTime(time(200) + 60, { ...dialog, index: c.cx.gotoDateIndex });
    await pass(1);
    expect(c.asks).toEqual([{ from: 141, to: 261 }, { from: 140, to: 260 }]);
  });

  it("puts the bar at an edge of the view at a given bar spacing (an interval switch keeping its date)", async () => {
    const c = loaded();
    // 100 bars of 10 px on a scale of 1000 px.
    void c.cx.goToTime(time(100) + 60, { ...dialog, edge: { side: "left", barSpacing: 10 } });
    await pass(1);
    void c.cx.goToTime(time(100) + 60, { ...dialog, edge: { side: "right", barSpacing: 10 } });
    await pass(1);
    expect(c.asks).toEqual([{ from: 100.5, to: 199.5 }, { from: 1.5, to: 100.5 }]);
  });

  it("shows the oldest bars from the left for a right edge older than the history", async () => {
    source.oldest = FIRST;
    const c = loaded();
    void c.cx.goToTime(FIRST - DAY / 2, { ...dialog, edge: { side: "right", barSpacing: 10 } });
    await pass(100);
    expect(c.cx.historyExhausted).toBe(true);
    expect(c.asks).toEqual([{ from: -0.5, to: 98.5 }]);
  });

  it("loads the bars back to a date before the loaded ones in one request, then centres it; a slow load dims the chart", async () => {
    source.delay = 300;
    const c = loaded();
    void c.cx.goToTime(FIRST - DAY, dialog);
    await pass(100);
    expect(requests).toEqual([{ before: FIRST, days: 4 }]);
    expect(c.dimmed).toEqual([]);
    // The load of the user's own jump is the pane's own move.
    expect(c.cx.syncGuard).toBe(false);
    await pass(100);
    expect(c.dimmed).toEqual([true]);
    await pass(150);
    expect(c.cx.allBars[0].time).toBe(FIRST - 6 * DAY);
    // The view on the same bars (864 came in front), then the date (bar 720) in the middle.
    expect(c.asks).toEqual([{ from: 1031.5, to: 1151.5 }, { from: 660, to: 780 }]);
    expect(c.dimmed).toEqual([true, false]);
  });

  it("does not dim for a fast load, and guards a load that is not the user's own move", async () => {
    const c = loaded();
    void c.cx.goToTime(FIRST - DAY);
    await pass(20);
    expect(c.cx.syncGuard).toBe(true);
    await pass(80);
    expect(c.asks).toEqual([{ from: 1031.5, to: 1151.5 }, { from: 660, to: 780 }]);
    expect(c.dimmed).toEqual([false]);
    await pass(100);
    expect(c.cx.syncGuard).toBe(false);
  });

  it("loads a window of bars around a date far back and centres it", async () => {
    const c = loaded();
    const date = START - 30 * DAY;
    void c.cx.goToTime(date, dialog);
    await pass(100);
    expect(c.cx.pastWindowEnd).toBe(date + 2 * DAY);
    expect(c.cx.allBars[0].time).toBe(date - 3 * DAY);
    expect(c.cx.allBars[432].time).toBe(date);
    expect(c.asks).toEqual([{ from: 372, to: 492 }]);
  });

  it("waits for another loader of older bars, then goes", async () => {
    source.delay = 300;
    const c = loaded();
    void c.cx.goToTime(FIRST - DAY, dialog);
    await pass(100);
    void c.cx.goToTime(time(250), dialog);
    await pass(150);
    expect(c.asks).toEqual([]);
    await pass(100);
    // The first jump's frame, then the second one's on the bars it loaded (bar 250 is bar 1114).
    expect(c.asks).toEqual([{ from: 1031.5, to: 1151.5 }, { from: 660, to: 780 }, { from: 1054, to: 1174 }]);
  });

  it("does nothing on a chart without bars", async () => {
    const c = chartOf();
    await c.cx.goToTime(time(100), dialog);
    await c.cx.goToRange(time(100), time(200));
    expect(c.asks).toEqual([]);
    expect(requests).toEqual([]);
  });
});

describe("Go to a range of dates", () => {
  it("frames it from the first bar at or after each end, as the user's own move", async () => {
    setDateRangeSync(true);
    const c = loaded();
    await c.cx.goToRange(time(100) + 1, time(200) + 1);
    expect(c.asks).toEqual([{ from: 100.5, to: 201.5 }]);
    expect(c.cx.syncGuard).toBe(false);
    await pass(20);
    expect(sent).toEqual([{ from: time(101), to: time(201), future: 0, sourceId: 1 }]);
  });

  it("takes the first bar at or after each end on daily bars too", async () => {
    source.dailyWhole = true;
    const c = chartOf({ interval: "1D" });
    c.load(dailyBars(), true);
    await c.cx.goToRange(dayTime(10) + 3600, dayTime(20) + 3600);
    expect(c.asks).toEqual([{ from: 10.5, to: 21.5 }]);
  });

  it("loads the bars back to its start first, and tells its caller once the range is framed", async () => {
    const c = loaded();
    let done = false;
    void c.cx.goToRange(FIRST - DAY, FIRST + DAY).then(() => { done = true; });
    await pass(20);
    expect(requests).toEqual([{ before: FIRST, days: 4 }]);
    expect(done).toBe(false);
    await pass(80);
    expect(c.asks).toEqual([{ from: 1031.5, to: 1151.5 }, { from: 719.5, to: 1008.5 }]);
    expect(done).toBe(true);
  });

  it("waits for another loader of older bars", async () => {
    const c = loaded();
    c.cx.loadingMore = true;
    let done = false;
    void c.cx.goToRange(time(100), time(200)).then(() => { done = true; });
    await pass(120);
    expect([c.asks, done]).toEqual([[], false]);
    c.cx.loadingMore = false;
    await pass(60);
    expect([c.asks, done]).toEqual([[{ from: 99.5, to: 200.5 }], true]);
  });
});

describe("the bar of a Go to date", () => {
  const bar = (t: number): OHLC => ({ time: t as OHLC["time"], open: 10, high: 11, low: 9, close: 10 });

  it("is the bar holding the time on intraday bars, else the first bar after it", () => {
    const c = chartOf();
    // Three bars, a gap, two bars.
    c.load([0, 600, 1200, 6000, 6600].map((t) => bar(FIRST + t)));
    const at = (sec: number) => c.cx.gotoDateIndex(FIRST + sec);
    expect([at(660), at(1799), at(3000), at(-50), at(9000)]).toEqual([1, 2, 3, 0, 4]);
  });

  it("is the first bar at or after the date on daily bars", () => {
    source.dailyWhole = true;
    const c = chartOf({ interval: "1D" });
    c.load(dailyBars(), true);
    expect([c.cx.gotoDateIndex(dayTime(10)), c.cx.gotoDateIndex(dayTime(10) + 3600)]).toEqual([10, 11]);
  });
});
