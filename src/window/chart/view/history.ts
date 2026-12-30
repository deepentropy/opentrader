import { translateWith } from "../../../i18n/translator";
/*
 * Bar history of a chart view: scroll-back paging with read-ahead, the newer pages of a window of past bars, the
 * loads that take the chart to a date, and the end-of-history icon. It creates the two parts that load through it:
 * the date-range sync (range-sync.ts) and the Go to jumps (goto.ts).
 */
import { onCleanup } from "solid-js";
import { isDarkColor } from "../canvas-util";
import { HISTORY_END_ICONS, HISTORY_END_MIN_BARS, type HistoryEndKind } from "../history-end-marker";
import { providerCapabilities } from "../../../data/providers/capabilities";
import { showNotice } from "../../../components/Dialogs";
import {
  DAILY_ARCHIVE_START,
  aggregateCandles,
  aggregateUnitFor,
  dailyLoadIsWhole,
  getBars,
  getBarsBefore,
  historyPageDays,
  isSecondResolution,
  shortPageSecs,
  splitSymbol,
  tickCount,
} from "../../../data/datafeed";
import { forwardPageEnd, getBarsBackTo } from "../../../data/bar-windows";
import { type Candle } from "../../../bindings";
import { isTransformType, type OHLC } from "../chart-types";
import { dayKeyer } from "../../../data/bars/day-key";
import {
  toOHLC,
  LOAD_MORE_THRESHOLD,
  SYNC_LOAD_MAX_BARS,
  FILL_PAGES,
  GOTO_WINDOW_PAGES,
  INDICATOR_RENDER_DEBOUNCE_MS,
} from "./helpers";
import { withParts, type ChartCx } from "./context";
import { waitBeforeRetry } from "../../../data/connection";
import type { SessionId } from "../../../data/session";
import { lastAtOrBefore, lowerBound } from "../../../data/bars/time-search";
import { pendingRange } from "../pending-range";
import { tradingDaysBetween, wantsPastWindow } from "../past-window";
import { serverNow } from "../../../data/server-clock";
import { createRangeSync, type RangeSyncApi } from "./range-sync";
import { createGoto, type GotoApi } from "./goto";

/** How often a window of past bars looks whether the view needs its next newer page. */
const NEWER_CHECK_MS = 100;

/** What createHistory adds to the chart context, with what its two parts add. */
export interface HistoryApi extends RangeSyncApi, GotoApi {
  completeHistory: (sym: string, int: string, session: SessionId, isCurrent: () => boolean) => Promise<void>;
  fetchGen: number;
  historyExhausted: boolean;
  loadingMore: boolean;
  maybeLoadOlder: () => void;
  /** A load's bars are set: the window of past bars handed to it, or the latest bars. */
  loadLanded: () => void;
  /** A load's bars are framed: the Go to or the action waiting for it goes on. */
  loadApplied: () => void;
  /** End of the window of past bars a Go to far back loaded (the next newer
   *  page starts there); null while the bars run to the latest one. */
  readonly pastWindowEnd: number | null;
  /** Leave a window of past bars: load the latest bars again, then `then`. */
  returnToLive: (then?: () => void) => void;
  openHistoryEndDialog: () => void;
  prefetch: {
    gen: number;
    beforeSec: number;
    rows: Promise<Candle[] | null>;
  } | null;
  startPrefetch: (sym: string, int: string, gen: number, beforeSec: number) => void;
  updateHistoryEnd: () => void;
}

/** What the range sync and the Go to jumps use of the bar loaders (each takes the members it reads). */
export interface BarLoader {
  /** Every loaded bar; in Bar Replay the bars replayed. */
  loaded: () => OHLC[];
  /** The view asked for, drawn or not yet. */
  viewRange: () => { from: number; to: number } | null;
  indexAtOrBefore: (targetSec: number) => number;
  indexAtOrAfter: (targetSec: number) => number;
  barsPerDay: () => number;
  dailyWhole: () => boolean;
  needsSyncLoad: (fromSec: number, maxBars?: number) => boolean;
  newerMissing: (toSec: number) => boolean;
  wantsWindow: (fromSec: number, toSec: number) => boolean;
  /** Load the bars [fromSec, toSec] lacks; false when the series changed underneath or a newer jump took over. */
  loadRange: (fromSec: number, toSec: number, wanted: () => boolean, minDays?: number) => Promise<boolean>;
}

/** What the bar loaders read of the chart context, with what the two parts read. */
type Needs = Pick<
  ChartCx,
  "activeType" | "allBars" | "appendBars" | "chart" | "controller" | "crosshairActive" | "currentTokens"
  | "dropFutureSeries" | "hidden" | "history" | "historyEnd" | "interval" | "lastLegendTime" | "liveVolBase"
  | "mainLastIndex" | "nextBars" | "prependBars" | "props" | "raw" | "rawDaily" | "refreshControlBars"
  | "refreshIndicatorLegend" | "refreshLegend" | "renderCompareAll" | "replaceBars" | "replayActive"
  | "replayOnPrepend" | "series" | "seriesId" | "session" | "sessions" | "setReloadTick" | "setSeriesData"
  | "sliceAtEnd" | "sliceFrom" | "updateCountdown" | "updateSessionBreaks" | "withCrosshairParked"
> &
  Parameters<typeof createRangeSync>[0] &
  Parameters<typeof createGoto>[0];

export function createHistory(cx: Needs): HistoryApi {
  const { currentTokens, historyEnd, props, refreshIndicatorLegend, refreshLegend } = cx;

  /** Scroll-back paging guards — block overlapping fetches and latch once the
   *  backend reports no older bars. Reset on symbol/interval change. */
  let loadingMore = false;
  let historyExhausted = false;
  /** See HistoryApi.pastWindowEnd. Live bars wait while it is set: they would
   *  follow the window's last bar with a gap. */
  let pastWindowEnd: number | null = null;
  /** Looks for a newer page while a window of past bars is shown (setPastWindowEnd). */
  let newerWatch: ReturnType<typeof setInterval> | undefined;
  /** Read-ahead of the next newer page of a window of past bars. */
  let newerPrefetch: { gen: number; from: number; to: number; toNow: boolean; rows: Promise<Candle[] | null> } | null = null;
  /** Run once the latest bars are back (returnToLive). */
  let afterLive: (() => void) | null = null;
  /** A window of past bars handed to the next load (series key, end, null when it reaches now), told when applied. */
  let pendingLoad: { series: string; end: number | null; resolve: (applied: boolean) => void } | null = null;
  /** A window of past bars is landing: the views the chart passes through
   *  before the Go to frames the date do not page. */
  let landing = false;

  let historyEndClose: (() => void) | null = null;
  // The notice goes with the chart.
  onCleanup(() => historyEndClose?.());
  /** Read-ahead buffer: the window older than the current oldest bar, fetched in
   *  the background after each load (and once after the initial load) so the
   *  next scroll-back prepends instantly instead of waiting on the network.
   *  Keyed by the fetch generation + the `beforeSec` it pages before, so a stale
   *  buffer is never consumed; holds the in-flight/resolved promise so the
   *  consumer awaits the same way whether it has landed yet or not. */
  let prefetch: { gen: number; beforeSec: number; rows: Promise<Candle[] | null> } | null = null;
  /** Monotonic fetch generation, bumped on every symbol/interval change. A page
   *  captures it at launch and bails in its `.then` if it moved — so a page
   *  started for an earlier series can never prepend/re-range a later one (an
   *  A→B→A switch re-matches the symbol, which is why an equality check wasn't
   *  enough and the chart could park on year-old bars). */
  let fetchGen = 0;

  /** End-of-history icon kind: none until scroll-back has nothing older; then
   *  "limit" when the oldest bar sits on the data plan's history floor or, for
   *  the daily family, on the first session of the daily archive (within a
   *  week), else "end" (with at least 400 bars). Hidden while the floor is
   *  unknown. */
  function historyEndKind(): HistoryEndKind | null {
    // The chart's first bar is the oldest loaded one (not a slice further on).
    if (!historyExhausted || loadingMore || loaded().length === 0 || cx.sliceFrom > 0) return null;
    const ent = providerCapabilities()?.entitlements;
    if (!ent) return null;
    const iv = cx.interval();
    const daily = cx.rawDaily.length > 0;
    const floor = daily ? ent.historyFloor.day : isSecondResolution(iv) ? ent.historyFloor.second : ent.historyFloor.minute;
    const oldest = (daily ? cx.rawDaily[0].time : loaded()[0].time) as number;
    const floorSec = floor ? Date.parse(`${floor}T00:00:00Z`) / 1000 : NaN;
    if (Number.isFinite(floorSec) && oldest - floorSec <= 7 * 86400) return "limit";
    if (daily && oldest - Date.parse(`${DAILY_ARCHIVE_START}T00:00:00Z`) / 1000 <= 7 * 86400) return "limit";
    return loaded().length >= HISTORY_END_MIN_BARS ? "end" : null;
  }
  function updateHistoryEnd() {
    const kind = historyEndKind();
    if (!kind) historyEndClose?.();
    historyEnd.setState({ kind, dark: isDarkColor(currentTokens().bg) });
  }
  function openHistoryEndDialog() {
    const kind = historyEnd.state().kind;
    if (!kind || historyEndClose) return;
    const sym = splitSymbol(props.symbol ?? "").ticker;
    historyEnd.setState({ active: true });
    historyEndClose = showNotice({
      title: kind === "end" ? "Start of history" : "History limit",
      text:
        kind === "end"
          ? translateWith("This is the first bar of {0}: there is no older data.", sym)
          : translateWith("Older {0} data exists but is not available: history on this interval stops here.", sym),
      iconPath: HISTORY_END_ICONS[kind],
      onClose: () => {
        historyEndClose = null;
        historyEnd.setState({ active: false });
      },
    });
  }

  /** One older window, or `null` on a transient backend error — so a failed
   *  fetch lets the user retry on the next scroll rather than latching
   *  "history exhausted" (which an empty result legitimately means). Never
   *  rejects, so it's safe to leave a background prefetch unawaited. */
  function fetchOlder(sym: string, int: string, beforeSec: number, spanDays?: number): Promise<Candle[] | null> {
    // Read the live session so older pages match the displayed series. A session
    // change bumps fetchGen + clears the prefetch buffer (see the symbol/session
    // effect), so an in-flight page for the old session is discarded on landing.
    return getBarsBefore(sym, int, beforeSec, cx.session(), spanDays).then((r) => r, () => null);
  }

  /** The bars of a window that ends at `beforeSec`, whole back to `fromSec`; `null` as fetchOlder. */
  function fetchWindow(sym: string, int: string, fromSec: number, beforeSec: number, spanDays: number): Promise<Candle[] | null> {
    return getBarsBackTo(sym, int, fromSec, beforeSec, cx.session(), spanDays).then((r) => r, () => null);
  }

  /** Indicator recompute after a history prepend, debounced. Every study
   *  recomputes over ALL bars, so running it on each landed page made a deep
   *  scroll-back O(n²); the older section shows without studies for a moment
   *  and they fill in once paging pauses. */
  let indicatorRenderTimer: number | undefined;
  function scheduleIndicatorRender() {
    window.clearTimeout(indicatorRenderTimer);
    indicatorRenderTimer = window.setTimeout(() => {
      indicatorRenderTimer = undefined;
      cx.withCrosshairParked(() => {
        cx.controller?.renderAll();
        cx.renderCompareAll();
      });
      refreshIndicatorLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
    }, INDICATOR_RENDER_DEBOUNCE_MS);
  }
  onCleanup(() => window.clearTimeout(indicatorRenderTimer));

  /** Read-ahead: fetch the window older than `beforeSec` into {@link prefetch}
   *  so the next scroll-back prepends instantly. No-op once history is exhausted
   *  or when that exact window is already buffering. */
  function startPrefetch(sym: string, int: string, gen: number, beforeSec: number) {
    if (historyExhausted) return;
    if (prefetch && prefetch.gen === gen && prefetch.beforeSec === beforeSec) return;
    prefetch = { gen, beforeSec, rows: fetchOlder(sym, int, beforeSec) };
  }

  /** Every loaded bar (the chart may be given a slice of them, bar-slice.ts); in Bar Replay the bars replayed. */
  const loaded = (): OHLC[] => (cx.replayActive ? cx.raw : cx.allBars);

  /** The view: the range asked for when the chart has not drawn it yet (it
   *  answers the one before until its next frame, and pages landing in the
   *  same frame moved the view from that one), else the drawn one. */
  function viewRange() {
    return cx.chart ? (pendingRange(cx.chart) ?? cx.chart.timeScale().getVisibleLogicalRange()) : null;
  }

  /** Scroll-back: when the visible range's left edge nears the oldest loaded
   *  bar, take one older window — from the read-ahead buffer if it's ready, else
   *  fetched inline — prepend it, shift the visible range by the number of bars
   *  added so the candles under the cursor stay put, then pipeline the *next*
   *  window so the following scroll-back is instant too. Guards against
   *  overlapping/duplicate fetches and a stale page landing after a
   *  symbol/interval switch. Mirrors the mock (ChartView.tsx:685-747). */
  function maybeLoadOlder() {
    if (!cx.chart || !cx.series || loadingMore || historyExhausted || landing) return;
    // Don't page while the initial/refetch window is still loading: the live
    // poller can seed `raw` with a single forming bar before history lands, and
    // paging off that would compute a bogus `before` (the newest bar) and
    // duplicate the recent window. Wait until real history has populated `raw`.
    if (cx.history.loading) return;
    // Older bars are loaded already: the slice moves to them (followSlice).
    if (cx.sliceFrom > 0) return;
    // The daily family pages its underlying daily bars (so 1W/1M re-aggregate);
    // second/minute page the displayed bars directly.
    const isDaily = cx.rawDaily.length > 0;
    const oldestSrc: { time: unknown }[] = isDaily ? cx.rawDaily : loaded();
    if (oldestSrc.length === 0) return;
    const range = viewRange();
    if (!range || range.from > LOAD_MORE_THRESHOLD) return;
    // Don't page when the whole loaded series is in view — the initial
    // fitContent() (and a fully zoomed-out chart) sits at from≈0 / to≈len-1.
    // The old guard tested the visible SPAN, but scrolling/zooming left into the
    // whitespace past bar 0 inflates the span (`from` goes negative) and wrongly
    // suppressed paging — the very gesture meant to load older bars. Instead,
    // only block while the newest bar is still on-screen (right edge near the
    // last index); once the latest bars scroll off the right, page.
    if (range.to >= cx.raw.length - 1 - LOAD_MORE_THRESHOLD && !fillsView(range.from)) return;

    loadingMore = true;
    const reqSym = props.symbol ?? "";
    const reqInt = cx.interval();
    const reqGen = fetchGen;
    const beforeSec = oldestSrc[0].time as number;
    // Consume the buffered window when it matches this exact request; otherwise
    // fetch inline (the user scrolled before the read-ahead landed).
    const buffered =
      prefetch && prefetch.gen === reqGen && prefetch.beforeSec === beforeSec ? prefetch.rows : null;
    prefetch = null;
    const source = buffered ?? fetchOlder(reqSym, reqInt, beforeSec);
    void source
      .then((rows) => {
        // The series moved on while the page was in flight — discard it. We key
        // off the generation token, not a symbol/interval equality check: an
        // A→B→A switch re-matches the symbol and would let a stale page from
        // the first A view prepend into and re-range the second, parking the
        // chart on year-old bars. The token never re-matches.
        if (!cx.chart || !cx.series) return;
        if (reqGen !== fetchGen) return;
        if (rows === null) return; // transient error — allow a later retry
        // Another prepend (the date-range sync loader) landed first: this page
        // would overlap it.
        if (((isDaily ? cx.rawDaily[0]?.time : loaded()[0]?.time) as number | undefined) !== beforeSec) return;
        const older = rows.filter((r) => (r.time as number) < beforeSec);
        if (older.length === 0) {
          historyExhausted = true;
          return;
        }
        if (!prependOlder(older, isDaily, reqInt)) return;
        // Pipeline the next older window so the following scroll-back is instant.
        const nextOldest = (isDaily ? cx.rawDaily[0]?.time : loaded()[0]?.time) as number | undefined;
        if (nextOldest !== undefined) startPrefetch(reqSym, reqInt, reqGen, nextOldest);
      })
      .finally(() => {
        loadingMore = false;
        updateHistoryEnd();
        // A view with room left takes the next page (fillsView).
        if (reqGen === fetchGen && (viewRange()?.from ?? 0) < 0) maybeLoadOlder();
      });
  }

  /** Pages taken to fill the view of the load `gen`. */
  let filled = { gen: -1, pages: 0 };

  /** Whether an older page is taken although the newest bar is in view, whose left edge is at `from`: the first page
   *  of a source of short ones (#473: a few bars of 1,000 ticks) can leave most of the chart empty. FILL_PAGES of them
   *  for one load at most: scrolling back asks for more. */
  function fillsView(from: number): boolean {
    const int = cx.interval();
    if (from >= 0 || cx.replayActive || (tickCount(int) === null && shortPageSecs(props.symbol, int) === null)) return false;
    if (filled.gen !== fetchGen) filled = { gen: fetchGen, pages: 0 };
    return filled.pages++ < FILL_PAGES;
  }

  /** End of a whole newer page starting at `from`. */
  const newerPageEnd = (sym: string, int: string, from: number) =>
    forwardPageEnd(sym, int, from, from + Math.ceil((historyPageDays(int) * 7) / 5 + 1) * 86400, cx.session());

  /** Newer page of a window of past bars: [from, to), `to` at most now (`toNow`: the page asked every bar up to the
   *  moment of the request, the clock has moved on when it lands). */
  function newerPage(sym: string, int: string, gen: number, from: number) {
    if (!newerPrefetch || newerPrefetch.gen !== gen || newerPrefetch.from !== from) {
      const now = serverNow() / 1000;
      const end = newerPageEnd(sym, int, from);
      const toNow = end >= now;
      const to = toNow ? now : end;
      // The trading days from `from`'s day on, holidays counted in.
      newerPrefetch = { gen, from, to, toNow, rows: fetchWindow(sym, int, from, to, tradingDaysBetween(from, to)) };
    }
    return newerPrefetch;
  }

  /** Read the newer page from `from` ahead. Not the one that reaches now: the live bars follow it, so it is asked
   *  when the view gets there (read ahead, it would miss the bars opened since). */
  function readNewerAhead(gen: number, from: number) {
    const sym = props.symbol ?? "";
    const int = cx.interval();
    if (newerPageEnd(sym, int, from) < serverNow() / 1000) newerPage(sym, int, gen, from);
  }

  /** The end of the window of past bars moves (null: the bars run to the latest one). The only place that sets it,
   *  and that decides when a newer page is looked for: all the time while the window is shown, by the view as it is
   *  then. Not on the view's changes: at the chart's right limit there are none (a landing page's view put back and a
   *  turn of the wheel in the same frame leave the chart at the limit it was at), and a check missed for any reason
   *  (another load under way, a view not drawn yet) was missed for good. */
  function setPastWindowEnd(end: number | null) {
    pastWindowEnd = end;
    if (end === null) {
      clearInterval(newerWatch);
      newerWatch = undefined;
    } else newerWatch ??= setInterval(loadNewerIfNeeded, NEWER_CHECK_MS);
  }
  onCleanup(() => clearInterval(newerWatch));

  /** Scroll forward in a window of past bars: when the view is near its last
   *  bar or past it, the next newer page is appended (the view stays on the
   *  same bars) and the following one is read ahead, one at a time. The page
   *  that reaches now ends the window: live bars come again. Called by the
   *  watch of setPastWindowEnd alone. */
  function loadNewerIfNeeded() {
    if (cx.hidden() || newerWait?.gen === fetchGen) return;
    if (pastWindowEnd === null || !cx.chart || !cx.series || loadingMore || landing || cx.history.loading) return;
    if (cx.replayActive || cx.raw.length === 0) return;
    // Newer bars are loaded already: the slice moves to them (followSlice).
    if (!cx.sliceAtEnd()) return;
    const range = viewRange();
    if (!range || range.to < cx.raw.length - 1 - LOAD_MORE_THRESHOLD) return;
    loadingMore = true;
    const gen = fetchGen;
    const page = newerPage(props.symbol ?? "", cx.interval(), gen, pastWindowEnd);
    void page.rows
      .then((rows) => {
        if (gen !== fetchGen || pastWindowEnd !== page.from || !cx.chart || !cx.series) return;
        if (rows === null) {
          // Transient error: asked again after a wait.
          newerPrefetch = null;
          const wait = (newerWait = { gen });
          void waitBeforeRetry(newerFailures++).then(() => {
            if (newerWait === wait) newerWait = null;
          });
          return;
        }
        newerFailures = 0;
        landNewer(page, rows);
      })
      .finally(() => {
        loadingMore = false;
        // The older side waited for this page.
        maybeLoadOlder();
      });
  }

  /** Newer pages that failed in a row, and the wait before the next try. */
  let newerFailures = 0;
  let newerWait: { gen: number } | null = null;

  /** A newer page of the window of past bars landed: its bars go at the end,
   *  and the window ends once a page reaches now (live bars come again), else
   *  the following page is read ahead. */
  function landNewer(page: { gen: number; to: number; toNow: boolean }, rows: Candle[]): void {
    newerPrefetch = null;
    const lastSec = cx.allBars[cx.allBars.length - 1].time as number;
    const newer = rows.filter((r) => (r.time as number) > lastSec);
    // As asked, not by the clock now: the request took time, and no page would ever reach now.
    setPastWindowEnd(page.toNow ? null : page.to);
    // Live bars come again on the bars just read: their volume baseline is taken from them.
    if (page.toNow) cx.liveVolBase = null;
    if (newer.length > 0) appendNewer(newer);
    if (pastWindowEnd === null) {
      cx.refreshControlBars();
      cx.updateCountdown();
    } else readNewerAhead(page.gen, pastWindowEnd);
  }

  /** Put `newer` (display bars after every loaded one) at the end of the
   *  series, the view kept on the same bars. */
  function appendNewer(newer: Candle[]) {
    if (!cx.chart || !cx.series) return;
    const ts = cx.chart.timeScale();
    const prevRange = viewRange();
    const shift = cx.appendBars(toOHLC(newer));
    barsChanged();
    if (prevRange) ts.setVisibleLogicalRange({ from: prevRange.from + shift, to: prevRange.to + shift });
  }

  /** The loaded bars changed (a page in front or at the end, missing bars put at their place): the series is given
   *  them, and what is drawn from them follows. */
  function barsChanged() {
    cx.setSeriesData();
    cx.updateSessionBreaks();
    scheduleIndicatorRender();
    if (!cx.crosshairActive) refreshLegend();
  }

  /** The view before bars are put in the series, for `pinView` to keep it on the same bars. */
  function viewPin() {
    // Brick types re-derive their items from the whole history (item
    // count unrelated to the bars added): the distance to the last item is
    // kept, at the same bar spacing.
    return { range: viewRange(), last: isTransformType(cx.activeType) ? cx.mainLastIndex() : null };
  }

  /** Put the view back on the bars it showed at `pin`, now `added` places further. `guard`: the move is not a move
   *  of the user (not saved, paged or sent to synced panes). */
  function pinView(pin: ReturnType<typeof viewPin>, added: number, guard = false) {
    if (!cx.chart || !pin.range) return;
    let by = added;
    if (isTransformType(cx.activeType)) {
      const last = cx.mainLastIndex();
      if (pin.last == null || last == null) return;
      by = last - pin.last;
    } else if (by === 0) return;
    if (guard) holdSyncGuard();
    cx.chart.timeScale().setVisibleLogicalRange({ from: pin.range.from + by, to: pin.range.to + by });
  }

  /** The daily family's bars built again from the daily rows `daily`, which become the loaded ones (weeks and
   *  months are aggregated from them). False, nothing done, while the symbol's sessions, which the aggregation
   *  cuts on, are not known: they come with the first daily load (getBars). */
  function reaggregateDaily(int: string, daily: Candle[]): boolean {
    const unit = aggregateUnitFor(int);
    const spec = cx.sessions()?.regular;
    if (unit && !spec) return false;
    cx.rawDaily = daily;
    cx.replaceBars(toOHLC(unit ? aggregateCandles(daily, unit, spec!) : daily));
    return true;
  }

  /** Put `older` (bars older than every loaded one: daily rows for the daily
   *  family, which re-aggregates them, else display bars) in front of the
   *  series, the view kept on the same bars. False when the symbol's sessions
   *  needed to aggregate them are not known yet. */
  function prependOlder(older: Candle[], isDaily: boolean, int: string): boolean {
    if (!cx.chart || !cx.series) return false;
    const pin = viewPin();
    const prevLen = cx.raw.length;
    if (isDaily) {
      // Bar Replay: the daily family is loaded whole; a re-aggregation here
      // would bring back the bars after the replay time.
      if (cx.replayActive) return false;
      if (!reaggregateDaily(int, [...older, ...cx.rawDaily])) return false;
    } else if (cx.replayActive) {
      cx.replayOnPrepend(toOHLC(older));
    }
    // Bars added in front of the chart's first bar (a slice keeps its bars: bar-slice.ts).
    const shift = !isDaily && !cx.replayActive ? cx.prependBars(toOHLC(older)) : null;
    barsChanged();
    // Pin the view by the bars actually added — aggregation can change the
    // count for 1W/1M, so use the length delta, not the raw page length.
    pinView(pin, Math.max(0, shift ?? cx.raw.length - prevLen));
    return true;
  }

  /** Put `rows` that the loaded series lacks (by time, up to its last bar) at
   *  their place: daily rows for the daily family, which re-aggregates them,
   *  else display bars. The bar at the right edge of the view stays there, at
   *  the same bar spacing. Returns the number of bars added. */
  function mergeMissing(rows: Candle[], isDaily: boolean, int: string): number {
    // Bar Replay: completed when the chart is back to live data.
    if (!cx.chart || !cx.series || cx.replayActive) return 0;
    const src: readonly { time: unknown }[] = isDaily ? cx.rawDaily : cx.allBars;
    if (src.length === 0) return 0;
    const lastSec = src[src.length - 1].time as number;
    const have = new Set(src.map((b) => b.time as number));
    const missing = rows.filter((r) => r.time != null && (r.time as number) <= lastSec && !have.has(r.time as number));
    if (missing.length === 0) return 0;
    const pin = viewPin();
    const anchor = pin.range ? Math.min(Math.max(Math.round(pin.range.to), 0), cx.raw.length - 1) : -1;
    const anchorSec = anchor >= 0 ? (cx.raw[anchor].time as number) : null;
    const byTime = (a: { time: unknown }, b: { time: unknown }) => (a.time as number) - (b.time as number);
    if (isDaily) {
      if (!reaggregateDaily(int, [...cx.rawDaily, ...missing].sort(byTime))) return 0;
    } else {
      cx.replaceBars([...cx.allBars, ...toOHLC(missing)].sort(byTime));
    }
    barsChanged();
    // The bar at the right edge, wherever it is now.
    pinView(pin, anchorSec !== null ? indexAtOrBefore(anchorSec) - anchor : 0);
    return missing.length;
  }

  /** A load that came back without a part of the company's history (daily
   *  archive, an earlier symbol, a symbol used in between: the server could
   *  not be reached for it) is read again until it is whole, and the missing
   *  bars are put at their place, the view kept on the same bars. Stops once
   *  `isCurrent()` is false (another series or a reload took the pane) or on a
   *  final error. */
  async function completeHistory(sym: string, int: string, session: SessionId, isCurrent: () => boolean) {
    for (let attempt = 0; ; attempt++) {
      await waitBeforeRetry(attempt);
      if (!isCurrent()) return;
      let whole;
      try {
        whole = await getBars(sym, int, session, isCurrent);
      } catch {
        return;
      }
      if (!isCurrent()) return;
      const isDaily = whole.daily !== null && cx.rawDaily.length > 0;
      const added = mergeMissing(isDaily ? whole.daily! : whole.bars, isDaily, int);
      if (added > 0) updateHistoryEnd();
      if (!whole.partial) return;
    }
  }

  /** Index of the newest loaded bar at or before `targetSec` (binary search on
   *  the time-ascending `raw`); 0 when the target predates every bar. */
  function indexAtOrBefore(targetSec: number): number {
    return Math.max(0, lastAtOrBefore(cx.raw, targetSec));
  }

  /** Index of the oldest loaded bar at or after `targetSec` (lower bound);
   *  the newest bar when the target is past every bar. */
  function indexAtOrAfter(targetSec: number): number {
    return Math.min(lowerBound(cx.raw, targetSec), cx.raw.length - 1);
  }

  /** True when the target predates the loaded bars and more can be loaded
   *  (below `maxBars`: Infinity asks whether the target is loaded at all). The
   *  daily family holds its full history already, except a data plugin's. */
  function needsSyncLoad(fromSec: number, maxBars = SYNC_LOAD_MAX_BARS): boolean {
    return (
      !dailyWhole() &&
      !historyExhausted &&
      loaded().length > 0 &&
      loaded().length < maxBars &&
      (loaded()[0].time as number) > fromSec
    );
  }

  /** The daily family's bars are the symbol's whole history (see dailyLoadIsWhole). */
  function dailyWhole(): boolean {
    return cx.rawDaily.length > 0 && dailyLoadIsWhole(props.symbol);
  }

  /** Distinct local calendar days among the loaded bars (≥ 1). */
  function loadedSessionDays(): number {
    const bars = loaded();
    if (bars.length === 0) return 1;
    const dayOf = dayKeyer(props.timeZone ?? "UTC");
    let days = 1;
    let cur = dayOf(bars[0].time as number);
    for (let i = 1; i < bars.length; i++) {
      const d = dayOf(bars[i].time as number);
      if (d !== cur) {
        days++;
        cur = d;
      }
    }
    return days;
  }

  /** Load history back to `t` in ONE request that reaches it, keeping the
   *  current view on the same bars meanwhile. Normally one round, more only
   *  when the trading-day estimate fell short (holidays). Every round must add
   *  older bars, else the loop stops. Depth is capped at SYNC_LOAD_MAX_BARS.
   *  `minDays`: least trading days per request (date-range sync loads one more
   *  screen, so a continued scroll lands on loaded bars instead of prepending
   *  on every move). Returns false when the series changed underneath (the
   *  caller must stop). */
  async function loadHistoryTo(t: number, wanted: () => boolean, minDays = 0): Promise<boolean> {
    const reqGen = fetchGen;
    const reqSym = props.symbol ?? "";
    const reqInt = cx.interval();
    while (needsSyncLoad(t) && wanted()) {
      // A data plugin's daily bars: its older pages in front, until the target (they re-aggregate for 1W/1M).
      if (cx.rawDaily.length > 0) {
        const before = cx.rawDaily[0].time as number;
        loadingMore = true;
        let page: Candle[] | null = null;
        try {
          page = await fetchOlder(reqSym, reqInt, before);
        } finally {
          loadingMore = false;
        }
        if (reqGen !== fetchGen || !cx.chart || !cx.series) return false;
        if (page === null) break; // transient error: frame what is loaded
        // Other bars took the chart meanwhile (another prepend): the page would land out of place.
        if ((cx.rawDaily[0]?.time as number | undefined) !== before) break;
        const olderDays = page.filter((r) => (r.time as number) < before);
        if (olderDays.length === 0) {
          historyExhausted = true;
          updateHistoryEnd();
          break;
        }
        prefetch = null;
        holdSyncGuard();
        if (!prependOlder(olderDays, true, reqInt)) break;
        continue;
      }
      const beforeSec = loaded()[0].time as number;
      // Size the request so the depth cap holds: bars per day measured on the
      // loaded bars, window clipped to the bars still allowed.
      const perDay = barsPerDay();
      const allowedDays = Math.floor((SYNC_LOAD_MAX_BARS - loaded().length) / perDay);
      if (allowedDays < 1) break;
      const spanDays = Math.min(Math.max(tradingDaysBetween(t, beforeSec), minDays), allowedDays);
      loadingMore = true;
      let rows: Candle[] | null = null;
      try {
        rows = await fetchOlder(reqSym, reqInt, beforeSec, spanDays);
      } finally {
        loadingMore = false;
      }
      if (reqGen !== fetchGen || !cx.chart || !cx.series) return false;
      if (rows === null) break; // transient error: frame what is loaded
      // Other bars took the chart meanwhile (Bar Replay started on a window of bars around its time, or another
      // prepend landed first): the page, older than the bars it was asked for, would land in front of newer or
      // overlapping ones (reports of bars out of time order, then "Cannot update oldest data" in the replay).
      if ((loaded()[0]?.time as number | undefined) !== beforeSec) break;
      const older = rows.filter((r) => (r.time as number) < beforeSec);
      if (older.length === 0) {
        historyExhausted = true;
        updateHistoryEnd();
        break;
      }
      const pin = viewPin();
      const prevLen = cx.raw.length;
      // In Bar Replay the replayed series takes them in front.
      let shift: number | null = null;
      if (cx.replayActive) cx.replayOnPrepend(toOHLC(older));
      else shift = cx.prependBars(toOHLC(older));
      prefetch = null;
      // The prepend itself fires a range change (same logical range, older
      // dates) before the view is put back below: guard it too, so it is not
      // persisted, paged or sent to synced panes / linked tabs.
      holdSyncGuard();
      barsChanged();
      pinView(pin, Math.max(0, shift ?? cx.raw.length - prevLen), true);
    }
    const nextOldest = (cx.rawDaily.length > 0 ? cx.rawDaily[0]?.time : loaded()[0]?.time) as number | undefined;
    if (nextOldest !== undefined) startPrefetch(reqSym, reqInt, reqGen, nextOldest);
    return true;
  }

  /** Display bars per trading day, measured on the loaded bars. */
  function barsPerDay(): number {
    return Math.max(1, loaded().length / loadedSessionDays());
  }

  /** True when a load to [fromSec, toSec] (a Go to, a sync target, a linked
   *  time) takes a window of past bars: more than GOTO_WINDOW_PAGES pages of
   *  history lie between the range and the loaded bars, before them or after
   *  the window shown. */
  function wantsWindow(fromSec: number, toSec: number): boolean {
    if (cx.rawDaily.length > 0 || cx.replayActive || cx.allBars.length === 0) return false;
    return wantsPastWindow({
      fromSec,
      toSec,
      firstSec: cx.allBars[0].time as number,
      lastSec: cx.allBars[cx.allBars.length - 1].time as number,
      olderMissing: needsSyncLoad(fromSec, Infinity),
      inWindow: pastWindowEnd !== null,
      pageDays: historyPageDays(cx.interval()),
      maxPages: GOTO_WINDOW_PAGES,
      pageSecs: shortPageSecs(props.symbol, cx.interval()),
    });
  }

  /** True when `toSec` is after the bars of a window of past bars. */
  function newerMissing(toSec: number): boolean {
    return pastWindowEnd !== null && !cx.replayActive && cx.allBars.length > 0 && toSec > (cx.allBars[cx.allBars.length - 1].time as number);
  }

  /** Page the newer bars of a window of past bars in, view kept on the same
   *  bars, until `toSec` is loaded or the window reaches now (live bars come
   *  again), as scrolling it right does. False when the series changed
   *  underneath. */
  async function loadNewerTo(toSec: number, wanted: () => boolean): Promise<boolean> {
    const gen = fetchGen;
    while (newerMissing(toSec) && wanted()) {
      const page = newerPage(props.symbol ?? "", cx.interval(), gen, pastWindowEnd!);
      loadingMore = true;
      let rows: Candle[] | null;
      try {
        rows = await page.rows;
      } finally {
        loadingMore = false;
      }
      if (gen !== fetchGen || !cx.chart || !cx.series) return false;
      if (rows === null) {
        newerPrefetch = null; // transient error: frame what is loaded, the watch asks again
        break;
      }
      if (pastWindowEnd === page.from) landNewer(page, rows);
    }
    return true;
  }

  /** Load the bars a jump or a sync target to [fromSec, toSec] lacks: far from
   *  the loaded bars a window around it (wantsWindow), else the history back
   *  to it and the newer pages of a window of past bars up to it, then a window
   *  when the depth cap stopped short of it (Bar Replay, or a chart scrolled
   *  far back already). False when the series changed underneath or a newer
   *  jump took over. */
  async function loadRange(fromSec: number, toSec: number, wanted: () => boolean, minDays = 0): Promise<boolean> {
    if (wantsWindow(fromSec, toSec)) return loadPastWindow(fromSec, toSec, wanted);
    if (!(await loadHistoryTo(fromSec, wanted, minDays))) return false;
    if (!(await loadNewerTo(toSec, wanted))) return false;
    // The daily family pages its daily bars (loadHistoryTo), never a window.
    if (!wanted() || cx.rawDaily.length > 0 || !needsSyncLoad(fromSec, Infinity)) return true;
    return loadPastWindow(fromSec, toSec, wanted);
  }

  /** Replace the bars by a window around [fromSec, toSec], half a page of the
   *  interval on each side, in one request (a source of short pages: a page
   *  after it, and the pages back to it). Older bars come with the
   *  scroll-back pager, newer ones with loadNewerIfNeeded; a window that reaches
   *  now is the live series again. False when the series changed underneath or
   *  a newer jump took over. */
  async function loadPastWindow(fromSec: number, toSec: number, wanted: () => boolean): Promise<boolean> {
    const sym = props.symbol ?? "";
    const int = cx.interval();
    const gen = fetchGen;
    // Half a page of the interval on each side: about the bars of a first load.
    const side = Math.ceil(historyPageDays(int) / 2);
    const now = serverNow() / 1000;
    const end = Math.min(now, forwardPageEnd(sym, int, toSec, toSec + Math.ceil((side * 7) / 5) * 86400, cx.session()));
    const rangeDays = Math.ceil(((toSec - fromSec) / 86400) * (5 / 7));
    loadingMore = true;
    let rows: Candle[] | null;
    try {
      rows = await fetchWindow(sym, int, fromSec, end, 2 * side + 1 + rangeDays);
    } finally {
      loadingMore = false;
    }
    if (gen !== fetchGen || !wanted() || !cx.chart || !cx.series) return false;
    // Nothing there (before the history floor) or an error: the loaded bars stay.
    if (!rows || rows.length === 0) return true;
    // Applied as a load of the series, through the chart's data apply (the
    // studies, compared symbols, framing and Bar Replay of a symbol switch).
    const series = cx.seriesId();
    const applied = new Promise<boolean>((resolve) => {
      pendingLoad?.resolve(false);
      pendingLoad = { series, end: end < now ? end : null, resolve };
    });
    cx.nextBars = { series, result: { bars: rows, daily: null, aggregate: null, partial: false } };
    landing = true;
    clearOldPoints();
    reload();
    return applied;
  }

  /** Before a load whose bars do not overlap the shown ones (a window of past
   *  bars, the latest bars after one): the studies and the future bars are
   *  cleared. Their old points would stay on the time scale until the studies'
   *  worker results come, and the view, kept by bar index across a study's
   *  redraw, would move to other dates when they go. */
  function clearOldPoints() {
    const shown = cx.raw;
    const all = cx.allBars;
    cx.raw = [];
    cx.allBars = [];
    cx.controller?.renderAll();
    cx.raw = shown;
    cx.allBars = all;
    cx.dropFutureSeries();
  }


  /** Load the series again (its next load takes cx.nextBars when set). */
  function reload() {
    fetchGen++;
    historyExhausted = false;
    prefetch = null;
    newerPrefetch = null;
    cx.setReloadTick((n) => n + 1);
  }

  function returnToLive(then?: () => void) {
    afterLive = then ?? null;
    clearOldPoints();
    reload();
  }

  /** The load the pending window was handed to (not a symbol or interval switch that came first). */
  let landedWindow = false;
  function loadLanded() {
    landedWindow = pendingLoad !== null && pendingLoad.series === cx.seriesId();
    setPastWindowEnd(landedWindow ? pendingLoad!.end : null);
    newerFailures = 0;
    newerPrefetch = null;
  }

  function loadApplied() {
    const load = pendingLoad;
    pendingLoad = null;
    if (pastWindowEnd !== null) readNewerAhead(fetchGen, pastWindowEnd);
    cx.refreshControlBars();
    // The last price of a window of past bars is not the present's.
    cx.updateCountdown();
    load?.resolve(landedWindow);
    // The Go to frames the date right after (its awaited continuation), painted in the next frame.
    // Then a view wider than the window (a thin symbol) pages in what it lacks on either side.
    if (landing) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          landing = false;
          maybeLoadOlder();
        }),
      );
    }
    const then = afterLive;
    afterLive = null;
    then?.();
  }

  // The two parts that load through the loaders above; these hold the sync's guard while a view lands that the pane
  // did not choose.
  const loader: BarLoader = { loaded, viewRange, indexAtOrBefore, indexAtOrAfter, barsPerDay, dailyWhole, needsSyncLoad, newerMissing, wantsWindow, loadRange };
  const sync = createRangeSync(cx, loader);
  const { holdSyncGuard } = sync;
  const goto = createGoto(cx, loader, sync);

  return withParts(
    {
      completeHistory,
      get fetchGen() {
        return fetchGen;
      },
      set fetchGen(v: typeof fetchGen) {
        fetchGen = v;
      },
      get historyExhausted() {
        return historyExhausted;
      },
      set historyExhausted(v: typeof historyExhausted) {
        historyExhausted = v;
      },
      get loadingMore() {
        return loadingMore;
      },
      set loadingMore(v: typeof loadingMore) {
        loadingMore = v;
      },
      loadApplied,
      loadLanded,
      maybeLoadOlder,
      openHistoryEndDialog,
      get pastWindowEnd() {
        return pastWindowEnd;
      },
      returnToLive,
      get prefetch() {
        return prefetch;
      },
      set prefetch(v: typeof prefetch) {
        prefetch = v;
      },
      startPrefetch,
      updateHistoryEnd,
    },
    sync.api,
    goto,
  );
}
