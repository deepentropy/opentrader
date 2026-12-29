/*
 * Go to a date or a range of dates on a chart view, a part of its history (history.ts creates it): the Go to dialog,
 * the receiving side of the time sync and of the linked tabs' time, an interval switch that keeps its date. The pane
 * loads the bars it lacks (the bar loaders of history.ts), then frames the date.
 */
import { intervalSeconds, isSecondOrMinute } from "../../../data/interval";
import { barsSpan } from "./helpers";
import { type ChartCx } from "./context";
import type { BarLoader } from "./history";
import type { RangeSync } from "./range-sync";

export type GotoOpts = {
  /** Centre the target even when it is already in view (the reference app Go to). */
  alignIfVisible?: boolean;
  /** The user's own move (Go to): the new view is persisted and sent to
   *  synced panes / linked tabs like a scroll. Sync followers leave it off. */
  driver?: boolean;
  /** Bar index of the target (default: the sync rule). */
  index?: (sec: number) => number;
  /** Put the target bar at this edge of the view at `barSpacing` instead of
   *  centring it at the current one (an interval switch keeping its date). */
  edge?: { side: "left" | "right"; barSpacing: number };
};

/** What createGoto adds to the chart context. */
export interface GotoApi {
  goToRange: (fromSec: number, toSec: number) => Promise<void>;
  goToTime: (targetSec: number, opts?: GotoOpts) => Promise<void>;
  gotoDateIndex: (sec: number) => number;
}

type Needs = Pick<ChartCx, "chart" | "historyExhausted" | "interval" | "loadingMore" | "raw" | "series" | "setDimmed" | "sliceAround">;
type Loader = Pick<BarLoader, "dailyWhole" | "indexAtOrAfter" | "indexAtOrBefore" | "loadRange" | "loaded" | "needsSyncLoad" | "viewRange" | "wantsWindow">;

export function createGoto(cx: Needs, loader: Loader, sync: Pick<RangeSync, "applySyncRange" | "holdSyncGuard" | "inboundLoads" | "syncIndex">): GotoApi {
  const { dailyWhole, indexAtOrAfter, indexAtOrBefore, loadRange, loaded, needsSyncLoad, viewRange, wantsWindow } = loader;
  const { applySyncRange, holdSyncGuard, syncIndex } = sync;

  /** Bar index for a "Go to" date (the reference app `_gotoTimeImpl`): intraday, the bar
   *  holding the time (the reference app aligns the target to its bar start), else the first
   *  bar after it; the first bar at/after the date on DWM. */
  function gotoDateIndex(sec: number): number {
    const iv = cx.interval();
    // Tick bars are found as daily ones are.
    const step = isSecondOrMinute(iv) ? intervalSeconds(iv) : null;
    if (step === null) return indexAtOrAfter(sec);
    const i = indexAtOrBefore(sec);
    const t = cx.raw[i].time as number;
    return t <= sec && sec < t + step ? i : indexAtOrAfter(sec);
  }

  /** Bumped per goToTime / goToRange call so a newer jump supersedes an
   *  in-flight older one. */
  let gotoGen = 0;
  /** Receiving side of "Time" sync and linked tabs (target aligned to the
   *  centre, no alignment when already visible): when the clicked time is
   *  already in view nothing moves; otherwise the pane loads the bars to it if
   *  needed (loadRange: far back a window of bars around it) and centres it at
   *  the current bar spacing. It only scrolls: the crosshair is the crosshair
   *  sync's business. The Go to dialog uses it with `alignIfVisible` and
   *  `driver` (the reference app `gotoTime`). */
  async function goToTime(targetSec: number, opts: GotoOpts = {}) {
    if (!cx.chart || !cx.series || cx.raw.length === 0) return;
    const ts = cx.chart.timeScale();
    // An edge takes the bar holding the time at the right, the first bar from it at the left.
    const indexOf = opts.index ?? (opts.edge ? (opts.edge.side === "right" ? indexAtOrBefore : indexAtOrAfter) : syncIndex);
    const isLoaded = (loaded()[0].time as number) <= targetSec || dailyWhole() || cx.historyExhausted;
    const cur = viewRange();
    const onChart = targetSec >= (cx.raw[0].time as number) && targetSec <= (cx.raw[cx.raw.length - 1].time as number);
    if (isLoaded && onChart && cur && !opts.alignIfVisible) {
      const idx = indexOf(targetSec);
      if (idx >= cur.from && idx <= cur.to) return;
    }
    // Another loader is prepending: retry once it is done.
    if (cx.loadingMore) {
      window.setTimeout(() => void goToTime(targetSec, opts), 50);
      return;
    }
    const myGoto = ++gotoGen;
    const wanted = () => myGoto === gotoGen;
    // Darken while the target history loads (same dim-and-hold treatment as a
    // symbol load), debounced so an in-memory jump never flashes it.
    const dimTimer = wantsWindow(targetSec, targetSec) || needsSyncLoad(targetSec) ? window.setTimeout(() => cx.setDimmed(true), 160) : 0;
    // A follower's load is not its own move (see inboundLoads).
    if (!opts.driver) sync.inboundLoads++;
    try {
      if (!(await loadRange(targetSec, targetSec, wanted))) return;
      if (myGoto !== gotoGen || !cx.chart) return;
      // The chart is given the loaded bars around the date (a slice elsewhere: bar-slice.ts).
      cx.sliceAround(targetSec);
      const idx = indexOf(targetSec);
      if (!opts.driver) holdSyncGuard();
      if (opts.edge) {
        const span = barsSpan(ts.width(), opts.edge.barSpacing);
        // A right edge older than the history (its floor): the oldest bars show from the left.
        const before = opts.edge.side === "right" && targetSec < (cx.raw[0].time as number);
        const from = opts.edge.side === "left" || before ? (before ? 0 : idx) - 0.5 : idx + 0.5 - span;
        ts.setVisibleLogicalRange({ from, to: from + span });
        return;
      }
      const r = viewRange();
      const span = r ? r.to - r.from : 120;
      ts.setVisibleLogicalRange({ from: idx - span / 2, to: idx + span / 2 });
    } finally {
      if (!opts.driver) sync.inboundLoads--;
      clearTimeout(dimTimer);
      // Only the latest jump clears the dim.
      if (myGoto === gotoGen) cx.setDimmed(false);
    }
  }

  /** Go to "Custom range" (the reference app `setTimeFrame` with a time range): load the
   *  history back to `fromSec` if needed (far back, a window around the range),
   *  then frame [fromSec, toSec] like a date-range sync target. The user's own
   *  move: persisted and sent to synced panes. */
  async function goToRange(fromSec: number, toSec: number) {
    if (!cx.chart || !cx.series || cx.raw.length === 0) return;
    // Retried once the other loader is done; the caller waits for the frame (a journal share pictures it).
    if (cx.loadingMore) {
      await new Promise((r) => window.setTimeout(r, 50));
      return goToRange(fromSec, toSec);
    }
    const myGoto = ++gotoGen;
    const wanted = () => myGoto === gotoGen;
    const dimTimer = wantsWindow(fromSec, toSec) || needsSyncLoad(fromSec) ? window.setTimeout(() => cx.setDimmed(true), 160) : 0;
    try {
      if (!(await loadRange(fromSec, toSec, wanted))) return;
      if (myGoto !== gotoGen || !cx.chart) return;
      // The reference app `gotoTimeRange`: both ends go to the first bar at/after their time.
      applySyncRange(fromSec, toSec, true, indexAtOrAfter);
    } finally {
      clearTimeout(dimTimer);
      if (myGoto === gotoGen) cx.setDimmed(false);
    }
  }

  return { goToRange, goToTime, gotoDateIndex };
}
