/*
 * Live bars of a chart view: the symbol's live slot, the merge of live bars
 * into the loaded series, the repaint (deferred while the tab is hidden), the
 * seconds REST refresh and the ticks of tick charts.
 */
import { createEffect, onCleanup, onMount } from "solid-js";
import { type MouseEventParams, type UTCTimestamp } from "lightweight-charts";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  getBars,
  getSecondBarsTail,
  isSecondResolution,
  setLiveSymbol,
  subscribeBars,
  tickCount,
  type LiveBar,
} from "../../../data/datafeed";
import { onTicks, setTickSubscription } from "../../../data/datafeed-live";
import { loadedSpan, mergeLiveBar, type LiveVolumeBase } from "../../../data/live-merge";
import { mergeTick, type TickFill } from "../../../data/tick-bars";
import { cachedSymbolSessions } from "../../../data/session";
import { noteSeriesUpdate, seriesLastTime, type OHLC } from "../chart-types";
import { toOHLC } from "./helpers";
import { type ChartCx } from "./context";
import { serverNow } from "../../../data/server-clock";

/** Shortest time between two live paints: 30 per second. The reference app's live updates come 25 ms apart at the
 *  closest (277 ms median), measured on a busy symbol. */
const LIVE_PAINT_MS = 33;

/** The bar a live paint gives the series' incremental update, or null to set the whole series again. The paint
 *  waits for the studies' results (up to LIVE_WAIT_MS): the series may have been given other bars
 *  meanwhile (another interval or symbol, a reload), whose newest bar can be later than the queued one, which the
 *  chart library refuses (#361). The bars' own newest bar is painted, the queued one only told which bar moved. */
export function liveUpdateBar(queued: OHLC | null, bars: readonly OHLC[], seriesLast?: number): OHLC | null {
  const last = bars[bars.length - 1];
  if (!queued || !last || last.time !== queued.time) return null;
  // Older than a bar the series holds (the list given to it was put in order, `bars` was not): an update would throw
  // "Cannot update oldest data", the whole series is set instead.
  if (seriesLast !== undefined && (queued.time as number) < seriesLast) return null;
  return last;
}

/** A live bar is left out while the series has no bars and its history is loading: the history has that bar. Once a
 *  load gave no bars (a symbol listed today), live bars start the series. */
export function liveBarWaitsForHistory(historyLoading: boolean, bars: readonly OHLC[]): boolean {
  return historyLoading && bars.length === 0;
}

/** What createLive adds to the chart context. */
export interface LiveApi {
  liveAppendedWhileHidden: boolean;
  liveDirty: boolean;
  liveVolBase: LiveVolumeBase | null;
  paintLive: (next: OHLC | null, appended: boolean) => void;
  withCrosshairParked: (fn: () => void) => void;
}

export function createLive(cx: ChartCx): LiveApi {
  const { currentTokens, hidden, history, paneId, props, refreshIndicatorLegend, refreshLegend } = cx;
  /** Live bars merged while hidden and not drawn yet. */
  let liveDirty = false;
  let liveAppendedWhileHidden = false;

  /** Live-volume baseline of the bars wider than what a tick covers: the forming bar's volume BEFORE the current
   *  trading day (1W/1M) or minute (5m, 1h…), whose volume is added on top. Taken again when the day or minute
   *  advances, the bar rolls over, or the series reloads (set to null). */
  let liveVolBase: LiveVolumeBase | null = null;
  /** When the bars were loaded (UNIX seconds): the baseline was last reset then. */
  let loadedAt = serverNow() / 1000;

  // ── Live ticks from the live feed ─────────────────────────────
  // Mirror the chart's `symbol` into the Rust WS task's subscription set,
  // under THIS pane's slot (multi-pane layouts each hold their own symbol).
  // The task diffs against its previous state and emits the minimal
  // subscribe/unsubscribe frames.
  createEffect(() => {
    const sym = props.symbol ?? null;
    setLiveSymbol(sym, String(paneId)).catch((e) => console.warn("[chart] setLiveSymbol failed:", e));
  });

  /** Merge one resolution-bucketed live bar (from the datafeed) into the
   *  chart's active bucket: extend the forming bar or append a new one.
   *
   *  Only candle/bar series get incremental updates this turn — the other
   *  chart types (line/area/baseline/Heikin-Ashi…) would need a per-type
   *  live-transform; tickets land in 3a-extras follow-ups. */
  /** Repaint after live-bar mutations: candle-family series take the cheap
   *  incremental `update`; every other type re-derives its per-type data from
   *  `raw` (line/area/HA/renko/… — a full setData at the 5s tick cadence is
   *  cheap and keeps ALL chart types live, not just candles). Studies + the
   *  legend recompute so indicators track the live bar; session breaks only
   *  need refreshing when a NEW bar appended (a day may have rolled over). */
  /** paintLive, or (hidden tab) remember that `raw` moved on and draw it
   *  once when the tab is shown. */
  function paintLiveOrDefer(next: OHLC | null, appended: boolean) {
    if (hidden()) {
      liveDirty = true;
      liveAppendedWhileHidden = liveAppendedWhileHidden || appended;
      return;
    }
    paintWhenCalculated(next, appended);
  }
  /** The live bar to paint: a tick merges into it, and it is painted at most every LIVE_PAINT_MS, after its
   *  studies' worker results (#259, #262). A newer tick of the same bar takes its place; another bar's sets the
   *  whole series again (next = null). Ticks that come while the studies calculate wait for the next paint. */
  let waiting: { next: OHLC | null; appended: boolean } | null = null;
  /** Waiting for the page to be shown again. */
  let waitingShown = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let calculating = false;
  let paintedAt = -Infinity;
  function paintWhenCalculated(next: OHLC | null, appended: boolean) {
    waiting = waiting
      ? { next: waiting.next && next && waiting.next.time === next.time ? next : null, appended: waiting.appended || appended }
      : { next, appended };
    schedulePaint();
  }
  /** The next live paint: at least LIVE_PAINT_MS after the one before, and not while the page is hidden (a minimised
   *  window, a browser tab in the background): it paints once shown. The chart library draws every series of the
   *  pane again on each paint, which at 60 per second takes cores on charts with many plots (#264). Not on an
   *  animation frame of its own: the chart library draws on the next one, a frame of ours before it was a second frame
   *  per live update with nothing drawn (#249). */
  function schedulePaint() {
    if (waitingShown || timer || calculating) return;
    const wait = Math.max(0, paintedAt + LIVE_PAINT_MS - performance.now());
    timer = setTimeout(() => {
      timer = null;
      if (!document.hidden) {
        paintNow();
        return;
      }
      waitingShown = true;
      const shown = () => {
        if (document.hidden) return;
        document.removeEventListener("visibilitychange", shown);
        waitingShown = false;
        paintNow();
      };
      document.addEventListener("visibilitychange", shown);
      stopWaitingShown = () => document.removeEventListener("visibilitychange", shown);
    }, wait);
  }
  let stopWaitingShown = () => {};
  function paintNow() {
    paintedAt = performance.now();
    const w = waiting;
    waiting = null;
    if (!w) return;
    const paint = () => {
      if (cx.series && !cx.swapping && !cx.replayActive) paintLive(w.next, w.appended);
    };
    const controller = cx.controller;
    if (!controller) {
      paint();
      return;
    }
    calculating = true;
    controller.whenLiveCalculated(() => {
      calculating = false;
      paint();
      if (waiting) schedulePaint();
    });
  }
  onCleanup(() => {
    stopWaitingShown();
    if (timer) clearTimeout(timer);
  });
  /** Run `fn` (several series data changes) with the crosshair parked. While a
   *  crosshair is shown, each data change of the library re-runs its hit test,
   *  which rebuilds every changed series' points over ALL bars (05/10/2026,
   *  .tmp/scroll-lag: ~280 ms of a 400 ms live update on a 87k-bar pane).
   *  Put back afterwards, without crosshair events: under the mouse, which a new bar that moved the view leaves over
   *  another bar (#453), the legend then following that bar; a mirrored crosshair on its time. */
  function withCrosshairParked(fn: () => void) {
    const at = cx.crosshairAt;
    if (!cx.chart || !cx.series || !at) {
      fn();
      return;
    }
    cx.chart.clearCrosshairPosition();
    try {
      fn();
    } finally {
      const { chart, series: s } = cx;
      const price = s?.coordinateToPrice(at.y);
      const underMouse = chart && at.x !== undefined ? (chart.timeScale().coordinateToTime(at.x) as number | null) : null;
      const time = underMouse ?? at.time;
      if (chart && s && price != null && cx.raw.length > 0 && time >= (cx.raw[0].time as number)) {
        try { chart.setCrosshairPosition(price as number, time as UTCTimestamp, s); } catch { /* time no longer on the chart */ }
        if (time !== at.time && at.x !== undefined) {
          const logical = chart.timeScale().coordinateToLogical(at.x);
          cx.emitCrosshair?.({ time, logical: logical ?? undefined, point: { x: at.x, y: at.y }, seriesData: new Map(), paneIndex: cx.mainPane() } as unknown as MouseEventParams);
        }
      }
    }
  }

  function paintLive(next: OHLC | null, appended: boolean) {
    withCrosshairParked(() => paintLiveData(next, appended));
  }
  function paintLiveData(queued: OHLC | null, appended: boolean) {
    if (!cx.series) return;
    const st = currentTokens().styles;
    // The chart given a slice of older bars (bar-slice.ts) keeps its series as it is; the studies update.
    const onChart = cx.sliceAtEnd();
    const next = liveUpdateBar(queued, cx.raw, seriesLastTime(cx.series));
    if (
      onChart &&
      next &&
      // Per-bar colours (prev-close colouring, hollow candles) are computed
      // in setDataForType; a bare update() would paint the live bar with the
      // series-default colours.
      ((cx.activeType === "candle" && !st.candle.prevClose) || (cx.activeType === "bar" && !st.bar.prevClose))
    ) {
      // ISeriesApi<"Candlestick"|"Bar">.update accepts CandlestickData; our
      // OHLC is shape-compatible (time + o/h/l/c).
      (cx.series as { update: (d: OHLC) => void }).update(next);
      noteSeriesUpdate(cx.series, next.time as number);
    } else if (onChart) {
      cx.setSeriesData();
    }
    // Recompute active studies against the mutated bars so indicator lines
    // track the live bar instead of lagging until the next reload.
    cx.controller?.renderAll(true);
    refreshIndicatorLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
    if (appended) { cx.updateSessionBreaks(); cx.renderCompareAll(); cx.syncJournalMarks(); }
    // A forming bar can push a new visible extreme without appending.
    else cx.updateHighLowLines();
    // Keep the legend on the latest bar unless the user is hovering one.
    if (!cx.crosshairActive) refreshLegend();
  }

  /** Live data is left out for now. */
  function liveHeld(): boolean {
    // Mid-transition the outgoing symbol's candles are still painted; ignore
    // ticks (which are for the incoming symbol) until the swap completes.
    if (cx.swapping) return true;
    // Bar Replay shows past bars: live bars wait for the end of the replay.
    if (cx.replayActive) return true;
    // A window of past bars: live bars come again once it reaches now.
    if (cx.pastWindowEnd !== null) return true;
    // The first history load is still under way (the app opens on an empty chart): the history brings this bar. A
    // live bar taken now made a one-bar chart that the studies were drawn on for the time the history took (#360).
    return liveBarWaitsForHistory(history.loading, cx.allBars);
  }

  /** Merge one live bar into `raw`. Returns the merged bar + whether it
   *  appended (null = stale/ignored). `repaint=false` lets batch callers (the
   *  seconds refetch loop) merge many bars and paint once at the end. */
  function applyLiveBar(bar: LiveBar, repaint = true): { next: OHLC; appended: boolean } | null {
    if (liveHeld()) return null;
    const all = cx.allBars;
    const merged = mergeLiveBar(
      all[all.length - 1],
      bar,
      cx.interval(),
      liveVolBase,
      // Cold daily loads include today's PARTIAL bar in the aggregate: it is
      // taken off the baseline. (The warm path excludes today, so the lookup
      // simply misses.)
      { ...loadedSpan(props.symbol, loadedAt), todayVolume: (day) => cx.rawDaily.find((c) => (c.time as number) === day)?.volume ?? 0 },
    );
    if (!merged) return null; // stale bar (older than last) — ignore
    liveVolBase = merged.volBase;
    const next = merged.bar as OHLC;
    cx.liveBar(next, merged.appended);
    // The feed repeats a bar until it moves: nothing to repaint then.
    if (repaint && merged.changed) paintLiveOrDefer(next, merged.appended);
    return { next, appended: merged.appended };
  }

  let unlistenAggregate: UnlistenFn | null = null;
  // Pane unmounted before the listen promise resolved — the late handle must
  // be released immediately or the Tauri listener leaks for the window's life.
  let aggregateDisposed = false;
  onMount(() => {
    // The datafeed filters by symbol and buckets by the current resolution;
    // accessors are read per-tick so the listener follows symbol/interval changes.
    subscribeBars(() => props.symbol, () => cx.interval(), applyLiveBar, () => cx.session()).then((u) => {
      if (aggregateDisposed) { u(); return; }
      unlistenAggregate = u;
    });
  });

  // ── Tick charts (#376) ─────────────────────────────────────────────
  // The pane's data plugin (or the app's own real-time stream) sends the
  // symbol's ticks while it shows a tick interval. A tick goes into the last bar until that bar holds N ticks, then
  // starts the next bar. A bar loaded with the history is a whole one: the
  // next tick starts a new bar.
  createEffect(() => {
    const sym = props.symbol ?? null;
    const ticks = tickCount(cx.interval()) !== null;
    setTickSubscription(ticks ? sym : null, String(paneId)).catch((e) => console.warn("[chart] setTickSubscription failed:", e));
  });
  /** The live bar this pane is filling with ticks, and how many it holds. */
  let tickBar: TickFill | null = null;
  let unlistenTicks: UnlistenFn | null = null;
  onMount(() => {
    onTicks((e) => {
      const n = tickCount(cx.interval());
      const sym = props.symbol;
      if (n === null || !sym || e.symbol.toUpperCase() !== sym.toUpperCase()) return;
      // As the history: the ticks of the chart's session only (a regular-session chart takes no pre-market trade).
      const spec = cachedSymbolSessions(sym)?.spec(cx.session());
      let painted: OHLC | null = null;
      let appended = false;
      for (const t of e.ticks) {
        const all = cx.allBars;
        const last = all[all.length - 1];
        // No bars yet (loading): the history has these ticks.
        if (!last || t.timeMs === null || t.price === null) continue;
        if (spec && !spec.contains(Math.floor(t.timeMs / 1000))) continue;
        const merged = mergeTick(last, tickBar, { timeMs: t.timeMs, price: t.price, volume: t.volume ?? 0 }, n);
        // A tick older than the last bar is in the history already.
        if (merged.appended && t.timeMs / 1000 < (last.time as number)) continue;
        if (liveHeld()) continue;
        painted = merged.bar as OHLC;
        cx.liveBar(painted, merged.appended);
        tickBar = merged.fill;
        appended ||= merged.appended;
      }
      if (painted) paintLiveOrDefer(painted, appended);
    }).then((u) => {
      if (aggregateDisposed) { u(); return; }
      unlistenTicks = u;
    });
  });

  // Seconds REST refresh. When the key is entitled to the 1-second stream, or
  // the symbol is a data plugin's (its quotes, #421),
  // live bars arrive through subscribeBars and this refetch re-anchors them to
  // the authoritative REST buckets; without the stream (or while it is
  // disconnected) this is the only live path — the per-minute snapshot
  // aggregate cannot form sub-minute bars. It refetches the TAIL (last ~10
  // minutes) on a cadence and merges it through the live-bar merge. A tail
  // that doesn't overlap the loaded series (gap — e.g. the app slept past the
  // tail window) falls back to the full 1-3 day window refetch.
  createEffect(() => {
    const sym = props.symbol;
    const id = cx.interval();
    const sess = cx.session();
    if (!sym || !isSecondResolution(id)) return;
    const TAIL_SEC = 600;
    /** The delayed feed lags 15 minutes: bars keep arriving that long after the session closes. */
    const FEED_LAG_SEC = 20 * 60;
    /** No new bar can come while the market is closed (and was already closed a feed delay ago):
     *  the tail would ask again for the same empty window all night. Unknown sessions poll. */
    const closed = () => {
      const s = cachedSymbolSessions(sym);
      const now = serverNow() / 1000;
      return !!s && s.status(now) === "closed" && s.status(now - FEED_LAG_SEC) === "closed";
    };
    /** Batch-merge refreshed bars at/after `lastTime`, then paint ONCE
     *  (per-bar repaints would re-derive the series data dozens of times per
     *  poll). Full-redraw path (next=null) so every series type repaints. */
    const mergeRows = (rows: OHLC[], lastTime: number) => {
      let appendedAny = false;
      let merged = false;
      for (const b of rows) {
        if ((b.time as number) < lastTime) continue;
        const res = applyLiveBar(
          {
            time: b.time as number,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume ?? 0,
          },
          false,
        );
        if (res) {
          merged = true;
          appendedAny = appendedAny || res.appended;
        }
      }
      if (merged) paintLiveOrDefer(null, appendedAny);
    };
    const stale = () => cx.swapping || sym !== props.symbol || id !== cx.interval();
    const fullRefetch = () =>
      getBars(sym, id, sess)
        .then((r) => {
          if (stale()) return;
          const lastTime = cx.allBars.length > 0 ? (cx.allBars[cx.allBars.length - 1].time as number) : undefined;
          if (lastTime === undefined) return;
          const rows = toOHLC(r.bars);
          // A source that gives its newest bars only (#473) has none back to the chart's last one after a long sleep:
          // merged, they would leave a hole. The chart is loaded again.
          if (rows.length > 0 && (rows[0].time as number) > lastTime) {
            cx.fetchGen++;
            cx.prefetch = null;
            cx.setReloadTick((n) => n + 1);
            return;
          }
          mergeRows(rows, lastTime);
        })
        .catch(() => { /* transient fetch failure — next poll retries */ });
    const timer = window.setInterval(() => {
      // Not in a browser tab left in the background: the first poll back fills the gap.
      if (cx.swapping || document.hidden || history.loading || cx.raw.length === 0 || cx.pastWindowEnd !== null || closed()) return;
      const lastTime = cx.allBars[cx.allBars.length - 1].time as number;
      const tail = getSecondBarsTail(sym, id, lastTime - TAIL_SEC, sess);
      if (!tail) return;
      tail
        .then((rows) => {
          if (stale()) return;
          const ohlc = toOHLC(rows);
          if (ohlc.length === 0) return; // nothing new (closed market) — skip
          // Overlap check: the tail must reach back to (or past) the loaded
          // series' newest bar, else there's a gap only a full window can fill.
          if ((ohlc[0].time as number) > lastTime) {
            void fullRefetch();
            return;
          }
          mergeRows(ohlc, lastTime);
        })
        .catch(() => { /* transient fetch failure — next poll retries */ });
    }, 30_000);
    onCleanup(() => clearInterval(timer));
  });
  onCleanup(() => {
    aggregateDisposed = true;
    unlistenAggregate?.();
    unlistenTicks?.();
    // Clear only THIS pane's slot — sibling panes keep their live symbols.
    setLiveSymbol(null, String(paneId)).catch(() => {});
    setTickSubscription(null, String(paneId)).catch(() => {});
  });

  return {
    get liveAppendedWhileHidden() {
      return liveAppendedWhileHidden;
    },
    set liveAppendedWhileHidden(v: typeof liveAppendedWhileHidden) {
      liveAppendedWhileHidden = v;
    },
    get liveDirty() {
      return liveDirty;
    },
    set liveDirty(v: typeof liveDirty) {
      liveDirty = v;
    },
    get liveVolBase() {
      return liveVolBase;
    },
    set liveVolBase(v: typeof liveVolBase) {
      liveVolBase = v;
      if (v === null) loadedAt = serverNow() / 1000;
    },
    paintLive,
    withCrosshairParked,
  };
}
