/*
 * Date-range sync of a chart: the active pane sends its visible dates (to the panes of its layout, to the linked
 * tabs), a pane that receives a range loads the bars it lacks and frames it, as a view it did not choose itself.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DAY, FIRST, START, chartOf, dailyBars, dayTime, linked, pass, requests, sent, setDateRangeSync, setLinkDateRange, source, startClock, stopClock, time } from "./history-chart";

beforeEach(startClock);
afterEach(stopClock);

/** A chart on the latest bars (288 ten-minute bars), bars 168 to 287 in view. */
function loaded(opts: Parameters<typeof chartOf>[0] = {}) {
  const c = chartOf(opts);
  c.load();
  return c;
}

describe("date-range sync, the pane that drives", () => {
  it("sends its visible dates when a whole bar entered or left the view, and again when forced", () => {
    setDateRangeSync(true);
    const c = loaded();
    c.cx.broadcastRange(false);
    expect(sent).toEqual([{ from: time(168), to: time(287), future: 0, sourceId: 1 }]);
    // The same bars, moved by less than a bar.
    c.cx.broadcastRange(false);
    c.show({ from: 167.7, to: 287.4 });
    c.cx.broadcastRange(false);
    expect(sent.length).toBe(1);
    c.show({ from: 160.5, to: 280.5 });
    c.cx.broadcastRange(false);
    expect(sent[1]).toEqual({ from: time(161), to: time(280), future: 0, sourceId: 1 });
    c.cx.broadcastRange(true);
    expect(sent.length).toBe(3);
    expect(linked).toEqual([]);
  });

  it("sends nothing when it is not the active pane, during a symbol switch, or with the sync off", () => {
    setDateRangeSync(true);
    const other = loaded({ active: false });
    other.cx.broadcastRange(true);
    const c = loaded();
    c.cx.swapping = true;
    c.cx.broadcastRange(true);
    c.cx.swapping = false;
    setDateRangeSync(false);
    c.cx.broadcastRange(true);
    expect(sent).toEqual([]);
  });

  it("sends the share of its width after its newest bar, 0.9 at most", () => {
    setDateRangeSync(true);
    const c = loaded();
    c.show({ from: 187.5, to: 307.5 });
    c.cx.broadcastRange(false);
    expect(sent[0]).toEqual({ from: time(188), to: time(287), future: 20 / 120, sourceId: 1 });
    c.show({ from: 286.5, to: 406.5 });
    c.cx.broadcastRange(false);
    expect(sent[1]).toEqual({ from: time(287), to: time(287), future: 0.9, sourceId: 1 });
  });

  it("sends its range again when it becomes the active pane or the sync is switched on, not at a tab update", () => {
    setDateRangeSync(true);
    const c = loaded({ active: false });
    expect(sent).toEqual([]);
    c.setActive(true);
    expect(sent).toEqual([{ from: time(168), to: time(287), future: 0, sourceId: 1 }]);
    // The tab's toggles handed again, unchanged.
    setDateRangeSync(true);
    expect(sent.length).toBe(1);
    setDateRangeSync(false);
    setDateRangeSync(true);
    expect(sent.length).toBe(2);
    c.setActive(false);
    expect(sent.length).toBe(2);
  });

  it("sends a change to the linked tabs when the group's Date range channel is on, whatever the layout's sync", () => {
    setLinkDateRange(true);
    const c = loaded();
    c.cx.broadcastRange(false);
    expect(linked).toEqual([{ from: time(168), to: time(287), future: 0 }]);
    expect(sent).toEqual([]);
    // A forced send is the layout's.
    c.cx.broadcastRange(true);
    expect(linked.length).toBe(1);
    // With the layout's sync on (switched on, the range is sent to the layout): to both.
    setDateRangeSync(true);
    expect(sent.length).toBe(1);
    c.show({ from: 160.5, to: 280.5 });
    c.cx.broadcastRange(false);
    expect(linked[1]).toEqual({ from: time(161), to: time(280), future: 0 });
    expect(sent[1]).toEqual({ from: time(161), to: time(280), future: 0, sourceId: 1 });
    expect(linked.length).toBe(2);
  });

  it("keeps a view framed by new data off the linked tabs for two frames", async () => {
    setLinkDateRange(true);
    const c = loaded();
    c.cx.holdLinkQuiet();
    c.cx.broadcastRange(false);
    await pass(20);
    c.cx.broadcastRange(false);
    expect(linked).toEqual([]);
    await pass(20);
    c.cx.broadcastRange(false);
    expect(linked).toEqual([{ from: time(168), to: time(287), future: 0 }]);
  });
});

describe("date-range sync, a pane that follows", () => {
  it("frames a target on its loaded bars in a later task, as a view it did not choose: not sent on", async () => {
    setDateRangeSync(true);
    const c = loaded();
    c.cx.queueSyncRange(time(100), time(200));
    expect(c.asks).toEqual([]);
    expect(c.cx.syncTarget).toEqual({ from: time(100), to: time(200), future: 0 });
    await pass(1);
    expect(c.asks).toEqual([{ from: 99.5, to: 200.5 }]);
    expect(c.cx.syncTarget).toBeNull();
    expect(c.cx.syncGuard).toBe(true);
    // Drawn on the next frame, the guard held for two.
    await pass(20);
    expect(c.drawn()).toEqual({ from: 99.5, to: 200.5 });
    expect(c.cx.syncGuard).toBe(true);
    await pass(20);
    expect(c.cx.syncGuard).toBe(false);
    expect(sent).toEqual([]);
  });

  it("frames the latest target only", async () => {
    const c = loaded();
    c.cx.queueSyncRange(time(10), time(60));
    c.cx.queueSyncRange(time(100), time(200));
    await pass(1);
    expect(c.asks).toEqual([{ from: 99.5, to: 200.5 }]);
  });

  it("takes the first bar at or after each end on intraday bars, two bars at least", async () => {
    const c = loaded();
    c.cx.queueSyncRange(time(100) + 1, time(200) + 1);
    await pass(1);
    expect(c.asks[0]).toEqual({ from: 100.5, to: 201.5 });
    c.cx.queueSyncRange(time(100), time(100));
    await pass(1);
    expect(c.asks[1]).toEqual({ from: 99.5, to: 101.5 });
  });

  it("takes the bar of the day on daily bars", async () => {
    source.dailyWhole = true;
    const c = chartOf({ interval: "1D" });
    c.load(dailyBars(), true);
    c.cx.queueSyncRange(dayTime(10) + 3600, dayTime(20) + 3600);
    await pass(1);
    expect(c.asks).toEqual([{ from: 9.5, to: 20.5 }]);
    expect(requests).toEqual([]);
  });

  it("keeps its right margin when the range reaches its newest bar", async () => {
    const c = loaded();
    c.cx.queueSyncRange(time(200), time(287));
    await pass(1);
    expect(c.asks).toEqual([{ from: 199.5, to: 292.5 }]);
  });

  it("keeps the driving pane's share of width after the newest bar", async () => {
    const c = loaded();
    c.cx.queueSyncRange(time(188), time(287), 0.25);
    await pass(1);
    expect(c.asks).toEqual([{ from: 187.5, to: 187.5 + 100 / 0.75 }]);
  });

  it("loads the bars a target lacks once the driver is still, in one request, its view kept meanwhile", async () => {
    const c = loaded();
    c.cx.queueSyncRange(FIRST - DAY, FIRST + DAY);
    await pass(150);
    // The driver still moves.
    c.cx.queueSyncRange(FIRST - DAY, FIRST + DAY);
    await pass(190);
    expect(requests).toEqual([]);
    await pass(20);
    // Back to the target, with the days of the range (a screen more): the scroll that goes on lands on loaded bars.
    expect(requests).toEqual([{ before: FIRST, days: 5 }]);
    expect(c.cx.syncGuard).toBe(true);
    expect(c.asks).toEqual([]);
    await pass(60);
    expect(c.cx.allBars[0].time).toBe(FIRST - 7 * DAY);
    // The view on the same bars (1008 came in front), then the target.
    expect(c.asks).toEqual([{ from: 1175.5, to: 1295.5 }, { from: 863.5, to: 1152.5 }]);
    expect(c.cx.syncTarget).toBeNull();
    // The window before is read ahead.
    expect(requests).toEqual([{ before: FIRST, days: 5 }, { before: FIRST - 7 * DAY, days: undefined }]);
    await pass(100);
    expect(c.cx.syncGuard).toBe(false);
  });

  it("frames the newer target that came during a load, not the one it loaded for", async () => {
    const c = loaded();
    c.cx.queueSyncRange(FIRST - DAY, FIRST + DAY);
    await pass(220);
    expect(requests.length).toBe(1);
    c.cx.queueSyncRange(time(100), time(200));
    await pass(100);
    expect(c.asks).toEqual([{ from: 1175.5, to: 1295.5 }, { from: 1107.5, to: 1208.5 }]);
  });

  it("shows its oldest bars at the current zoom for a target older than all its history", async () => {
    source.oldest = FIRST;
    const c = loaded();
    c.cx.queueSyncRange(FIRST - DAY, FIRST - DAY / 2);
    await pass(300);
    expect(c.cx.historyExhausted).toBe(true);
    expect(c.asks).toEqual([{ from: -0.5, to: 119.5 }]);
  });

  it("loads a window of bars around a target far back", async () => {
    const c = loaded();
    const from = START - 30 * DAY;
    c.cx.queueSyncRange(from, from + DAY / 2);
    await pass(300);
    // Half a page after the range, the range and half a page before it.
    expect(c.cx.pastWindowEnd).toBe(from + DAY / 2 + 2 * DAY);
    expect(c.cx.allBars[0].time).toBe(from - 3.5 * DAY);
    expect(c.asks).toEqual([{ from: 503.5, to: 576.5 }]);
    expect(c.cx.allBars[504].time).toBe(from);
  });

  it("keeps a target that comes before its bars, and frames it when asked once they are loaded", async () => {
    const c = chartOf();
    c.cx.queueSyncRange(time(100), time(200));
    await pass(100);
    expect(c.asks).toEqual([]);
    expect(c.cx.syncTarget).not.toBeNull();
    c.load();
    c.cx.scheduleSyncRun(0);
    await pass(1);
    expect(c.asks).toEqual([{ from: 99.5, to: 200.5 }]);
  });

  it("waits for another loader of older bars", async () => {
    const c = loaded();
    c.cx.loadingMore = true;
    c.cx.queueSyncRange(time(100), time(200));
    await pass(120);
    expect(c.asks).toEqual([]);
    c.cx.loadingMore = false;
    await pass(60);
    expect(c.asks).toEqual([{ from: 99.5, to: 200.5 }]);
  });

  it("asks nothing once the chart is closed", async () => {
    const c = loaded();
    c.cx.queueSyncRange(FIRST - DAY, FIRST + DAY);
    c.dispose();
    await pass(1000);
    expect(requests).toEqual([]);
    expect(c.asks).toEqual([]);
  });
});

describe("what the other parts keep on the history part", () => {
  it("a linked time waiting for the bars, the crosshair's mute, the loaders' state", () => {
    const c = loaded();
    expect([c.cx.pendingLinkTime, c.cx.suppressCrosshairBroadcast, c.cx.loadingMore, c.cx.historyExhausted, c.cx.prefetch]).toEqual([null, false, false, false, null]);
    c.cx.pendingLinkTime = time(5);
    c.cx.suppressCrosshairBroadcast = true;
    c.cx.historyExhausted = true;
    c.cx.fetchGen += 2;
    expect([c.cx.pendingLinkTime, c.cx.suppressCrosshairBroadcast, c.cx.historyExhausted, c.cx.fetchGen]).toEqual([time(5), true, true, 2]);
    // A read-ahead is not started once the history is exhausted.
    c.cx.startPrefetch("NASDAQ:AAPL", "10", 2, FIRST);
    expect(c.cx.prefetch).toBeNull();
    c.cx.historyExhausted = false;
    c.cx.startPrefetch("NASDAQ:AAPL", "10", 2, FIRST);
    expect(c.cx.prefetch).toMatchObject({ gen: 2, beforeSec: FIRST });
  });
});
