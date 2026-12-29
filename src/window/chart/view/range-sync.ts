/*
 * Date-range sync of a chart view, a part of its history (history.ts creates it): the active pane sends its visible
 * dates to the panes of its layout and to the linked tabs; a pane that receives a range loads the bars it lacks and
 * frames it. It holds the guards of a view the pane did not choose itself, which the bar loaders and the Go to jumps
 * hold too.
 */
import { createEffect, createMemo, onCleanup, untrack } from "solid-js";
import { layoutSync } from "../layout-sync";
import { isSecondOrMinute } from "../../../data/interval";
import { activeLink, postLinkRange } from "../../../data/tab-link-bus";
import { MIN_VISIBLE_BARS, SYNC_MIN_BARS, MAX_FUTURE_SHARE, SYNC_LOAD_QUIET_MS } from "./helpers";
import { type ChartCx } from "./context";
import { emitAppEvent } from "../../../data/app-events";
import { shownRangeStart, tradingDaysBetween } from "../past-window";
import type { BarLoader } from "./history";

/** What createRangeSync adds to the chart context. */
export interface RangeSyncApi {
  broadcastRange: (force: boolean) => void;
  holdLinkQuiet: () => void;
  pendingLinkTime: number | null;
  queueSyncRange: (from: number, to: number, future?: number) => void;
  scheduleSyncRun: (delayMs: number) => void;
  suppressCrosshairBroadcast: boolean;
  readonly syncGuard: boolean;
  readonly syncTarget: {
    from: number;
    to: number;
    future: number;
  } | null;
}

/** The range sync as its history part holds it: what it adds to the context, and what the bar loaders and the Go to
 *  jumps use of it. */
export interface RangeSync {
  api: RangeSyncApi;
  /** A view the pane did not choose is about to land: guarded for two frames. */
  holdSyncGuard: () => void;
  /** Loads for an inbound target in flight: the pane stays guarded while there are some. */
  inboundLoads: number;
  syncIndex: (sec: number) => number;
  applySyncRange: (fromSec: number, toSec: number, driver?: boolean, indexOf?: (sec: number) => number, future?: number) => void;
}

type Needs = Pick<ChartCx, "chart" | "chartReady" | "history" | "interval" | "loadingMore" | "paneId" | "props" | "raw" | "series" | "sliceAround" | "swapping">;
type Loader = Pick<BarLoader, "barsPerDay" | "indexAtOrAfter" | "indexAtOrBefore" | "loadRange" | "loaded" | "needsSyncLoad" | "newerMissing" | "viewRange">;

export function createRangeSync(cx: Needs, loader: Loader): RangeSync {
  const { chartReady, paneId, props } = cx;
  const { barsPerDay, indexAtOrAfter, indexAtOrBefore, loadRange, loaded, needsSyncLoad, newerMissing, viewRange } = loader;

  // Suppress flags: set while APPLYING an inbound sync so the resulting
  // crosshair / range event isn't re-broadcast (which would echo-loop).
  let suppressCrosshairBroadcast = false;
  let suppressRangeBroadcast = false;
  // "Date range" sync rules: ONLY the active pane drives, it broadcasts only
  // when a whole bar enters/leaves the view, and followers apply the LATEST
  // target in a later task, loading any missing history to the target in one
  // request first.
  // Whole-bar key (first/last visible bar times) of the last broadcast.
  let lastRangeKey = "";
  // Latest inbound target; a newer one replaces it before it is applied.
  let syncTarget: { from: number; to: number; future: number } | null = null;
  let syncTimer: number | undefined;
  // When the latest target arrived (history loads wait for a still driver).
  let syncTargetAt = 0;
  // True while the sync loader loads the bars of its target.
  let syncLoading = false;
  // Guard while an inbound range lands. The library applies setVisibleRange on
  // its NEXT paint and fires the range-change callback there, so the guard is
  // held for two frames: no broadcast, no persist, no scroll-back pager for a
  // view the pane did not choose itself.
  let syncGuard = false;
  let syncGuardSeq = 0;
  // Loads for an inbound target in flight (sync follower, linked time): the
  // views the data apply of a window of past bars frames are not this pane's
  // own either. The view framed after them holds the guard above.
  let inboundLoads = 0;
  const holdSyncGuard = () => {
    syncGuard = true;
    const my = ++syncGuardSeq;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (my === syncGuardSeq) syncGuard = false;
    }));
  };
  // Held for two frames after new data framed the view (load, tab switch,
  // interval switch): that view is not a user change, so it is not sent to
  // linked tabs (only the active chart's range changes are sent, and a tab
  // switch reloads nothing).
  let linkQuiet = false;
  let linkQuietSeq = 0;
  const holdLinkQuiet = () => {
    linkQuiet = true;
    const my = ++linkQuietSeq;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (my === linkQuietSeq) linkQuiet = false;
    }));
  };
  // A linked time that arrived while this pane was loading its bars.
  let pendingLinkTime: number | null = null;

  // ── Date-range sync, driver side ────────────────────────────────────────
  /** Broadcast this pane's visible dates when it is the ACTIVE pane and a
   *  whole bar entered or left the view (only the active chart drives).
   *  Dates, not logical indices, so panes on
   *  other intervals line up. `force` re-sends an unchanged range (pane just
   *  became active, or sync was just switched on). A change the user made is
   *  also sent to linked tabs when the group's Date range channel is on,
   *  independent of this layout's own toggle. */
  function broadcastRange(force: boolean) {
    if (!cx.chart || !props.active || cx.swapping || suppressRangeBroadcast) return;
    const toLayout = layoutSync().dateRange;
    const toLink = !force && !linkQuiet && !!activeLink()?.channels.dateRange;
    if (!toLayout && !toLink) return;
    const r = cx.chart.timeScale().getVisibleRange();
    if (!r) return;
    const future = futureShare();
    const key = `${r.from}:${r.to}:${future.toFixed(2)}`;
    if (!force && key === lastRangeKey) return;
    lastRangeKey = key;
    if (toLayout) {
      emitAppEvent("chart-sync-range", { from: r.from as number, to: r.to as number, future, sourceId: paneId });
    }
    if (toLink) postLinkRange(r.from as number, r.to as number, future);
  }
  /** Share of this pane's width after its newest bar (0 when the newest bar is
   *  not in view). The visible dates stop at that bar, so without it a pane
   *  scrolled into that space made the others stretch to their newest bar
   *  instead of scrolling with it. */
  function futureShare(): number {
    const lr = cx.chart?.timeScale().getVisibleLogicalRange();
    const last = cx.raw.length - 1;
    const all = loaded();
    if (!lr || last < 0 || cx.raw[last].time !== all[all.length - 1]?.time) return 0;
    const span = lr.to - lr.from;
    const after = lr.to - (last + 0.5);
    return span > 0 && after > 0 ? Math.min(MAX_FUTURE_SHARE, after / span) : 0;
  }
  // Every chart re-syncs to the newly active chart's range when the active
  // chart changes or date-range sync is switched on. Memos, so only a real
  // change counts: `layoutSync()` and `props.active` re-run with every tab
  // update (a follower's saved view range too), which re-sent the active
  // range and undid any scroll of a pane that is not the active one.
  const dateRangeSyncOn = createMemo(() => layoutSync().dateRange);
  const isActive = createMemo(() => !!props.active);
  createEffect(() => {
    chartReady();
    if (!isActive() || !dateRangeSyncOn()) return;
    untrack(() => broadcastRange(true));
  });

  // ── Date-range sync, follower side ──────────────────────────────────────
  /** Queue an inbound date-range target. Only the latest target is kept, and
   *  it is applied in a later task so the driving pane's gesture never waits
   *  on its followers (a newer target supersedes the previous request). */
  function queueSyncRange(from: number, to: number, future = 0) {
    syncTarget = { from, to, future };
    syncTargetAt = performance.now();
    scheduleSyncRun(0);
  }
  function scheduleSyncRun(delayMs: number) {
    if (syncTimer !== undefined) return;
    syncTimer = window.setTimeout(() => {
      syncTimer = undefined;
      void runSyncRange();
    }, delayMs);
  }
  onCleanup(() => window.clearTimeout(syncTimer));

  /** Apply the latest date-range target: load the bars it lacks (history
   *  back to it in one request, the newer pages of a window of past bars up to
   *  it, or far from the loaded bars a window around it, as the Go to does),
   *  then frame the target once. */
  async function runSyncRange() {
    if (!syncTarget || syncLoading || !cx.chart || !cx.series) return;
    // No data yet (first load / symbol swap): the apply effect re-runs this
    // once the bars land.
    if (cx.raw.length === 0 || cx.history.loading || cx.swapping) return;
    // The scroll-back pager or a time-sync jump is prepending: wait for it, so
    // two loaders never prepend overlapping windows.
    if (cx.loadingMore) {
      scheduleSyncRun(50);
      return;
    }
    const target = syncTarget;
    const from = shownFrom(target.from, target.to);
    // Missing bars: wait until the driver is still, so a scroll loads once
    // at its end instead of on every move (the pane holds its view meanwhile).
    const missing = needsSyncLoad(from, Infinity) || newerMissing(target.to);
    const quietIn = SYNC_LOAD_QUIET_MS - (performance.now() - syncTargetAt);
    if (quietIn > 0 && missing) {
      scheduleSyncRun(quietIn);
      return;
    }
    syncLoading = true;
    inboundLoads++;
    try {
      if (!(await loadRange(from, target.to, () => true, tradingDaysBetween(from, target.to)))) return;
    } finally {
      syncLoading = false;
      inboundLoads--;
    }
    // A newer target came during the load: loaded and framed by its own run.
    if (syncTarget !== target) {
      scheduleSyncRun(0);
      return;
    }
    syncTarget = null;
    applySyncRange(from, target.to, false, syncIndex, target.future);
  }

  /** Start of the part of [fromSec, toSec] this pane can show (shownRangeStart):
   *  the range itself when its start is loaded. */
  function shownFrom(fromSec: number, toSec: number): number {
    if (!cx.chart || !needsSyncLoad(fromSec, Infinity)) return fromSec;
    const ts = cx.chart.timeScale();
    return shownRangeStart(fromSec, toSec, ts.width() / ts.options().minBarSpacing, barsPerDay());
  }

  /** Bar index holding a synced time on this pane: the bar of that day on
   *  daily/weekly/monthly (DWM targets snap to the trading day), the first
   *  bar at/after it on intraday frames. */
  function syncIndex(sec: number): number {
    const iv = cx.interval();
    // Tick bars snap as daily ones do here.
    const dwm = !isSecondOrMinute(iv);
    return dwm ? indexAtOrBefore(sec) : indexAtOrAfter(sec);
  }

  /** Frame [fromSec, toSec] on this pane:
   *  the same dates as the driving pane, bar spacing adapting to fit (the
   *  library's min bar spacing then keeps the right edge). `driver`: the
   *  user's own move (Go to custom range), not guarded like an inbound sync.
   *  `indexOf`: bar index of a time (default: the sync rule). `future`: share
   *  of the driving pane's width after its newest bar, kept here so the panes
   *  scroll together into that space. */
  function applySyncRange(fromSec: number, toSec: number, driver = false, indexOf: (sec: number) => number = syncIndex, future = 0) {
    const guard = () => { if (!driver) holdSyncGuard(); };
    if (!cx.chart || cx.raw.length === 0) return;
    // The chart is given the loaded bars of the range (a slice elsewhere: bar-slice.ts).
    cx.sliceAround(toSec < (loaded()[0]?.time as number) ? toSec : fromSec);
    const ts = cx.chart.timeScale();
    const last = cx.raw.length - 1;
    // Target entirely older than the loaded history (history floor or the sync
    // depth cap): show the oldest bars at the current zoom instead of
    // collapsing onto one bar.
    if (toSec < (cx.raw[0].time as number)) {
      const cur = viewRange();
      const span = cur ? Math.max(MIN_VISIBLE_BARS, cur.to - cur.from) : 100;
      guard();
      ts.setVisibleLogicalRange({ from: -0.5, to: span - 0.5 });
      return;
    }
    const i = indexOf(fromSec);
    let l = Math.max(i, indexOf(toSec));
    if (l - i + 1 < SYNC_MIN_BARS) l = i + SYNC_MIN_BARS - 1;
    if (future > 0) {
      guard();
      ts.setVisibleLogicalRange({ from: i - 0.5, to: i - 0.5 + (l - i + 1) / (1 - future) });
      return;
    }
    // A range reaching the latest bar keeps the pane's right margin.
    if (l >= last) l = Math.max(l, last + (ts.options().rightOffset ?? 0));
    guard();
    ts.setVisibleLogicalRange({ from: i - 0.5, to: l + 0.5 });
  }

  return {
    api: {
      broadcastRange,
      holdLinkQuiet,
      get pendingLinkTime() {
        return pendingLinkTime;
      },
      set pendingLinkTime(v: typeof pendingLinkTime) {
        pendingLinkTime = v;
      },
      queueSyncRange,
      scheduleSyncRun,
      get suppressCrosshairBroadcast() {
        return suppressCrosshairBroadcast;
      },
      set suppressCrosshairBroadcast(v: typeof suppressCrosshairBroadcast) {
        suppressCrosshairBroadcast = v;
      },
      get syncGuard() {
        return syncGuard || inboundLoads > 0;
      },
      get syncTarget() {
        return syncTarget;
      },
    },
    holdSyncGuard,
    get inboundLoads() {
      return inboundLoads;
    },
    set inboundLoads(v: typeof inboundLoads) {
      inboundLoads = v;
    },
    syncIndex,
    applySyncRange,
  };
}
