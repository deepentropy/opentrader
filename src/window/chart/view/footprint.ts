/*
 * The intrabar data of a Volume footprint chart (#426): which data feeds it
 * (datafeed footprintIntervals: ticks, else the finest seconds, 1 minute and
 * 60 minutes the symbol serves under the chart interval), its load, its live
 * updates (the finest layer's live bars, or the ticks), a refresh of the
 * finest layer every minute, the summary table pane and what the legend's
 * footprint status shows.
 */
import { createEffect, createSignal, onCleanup, onMount, type Accessor } from "solid-js";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  footprintIntervals,
  footprintTicksSupported,
  getBars,
  getTicksSince,
  subscribeBars,
  type LiveBar,
} from "../../../data/datafeed";
import { onTicks, setTickSubscription } from "../../../data/datafeed-live";
import { cachedSymbolSessions } from "../../../data/session";
import { intervalSeconds, parseInterval } from "../../../data/interval";
import { loadedSpan, mergeLiveBar, type LiveVolumeBase } from "../../../data/live-merge";
import { serverNow } from "../../../data/server-clock";
import type { OHLC } from "../chart-types";
import type { FootprintStyle, IntrabarData, IntrabarLayer, IntrabarUnit } from "../footprint";
import type { FootprintSource } from "../footprint-view";
import { FOOTPRINT_SUMMARY_ID, FootprintSummaryPane } from "../footprint-summary";
import { volumeFormat } from "../../../data/volume-format";
import { localNumber } from "../../../i18n/format";
import { toOHLC } from "./helpers";
import { type ChartCx } from "./context";

/** What the legend's footprint status shows. */
export type FootprintStatus = {
  /** Intervals of the data feeding the footprints, finest first ("1T": ticks); empty when nothing finer than the
   *  chart's bars exists. */
  intervals: string[];
  /** The data is being read. */
  loading: boolean;
  ticks: boolean;
  /** The ticks do not reach the start of the latest session. */
  incomplete: boolean;
  /** Tick-based calculation is on but cannot be used: the symbol has no ticks, or the interval is above 1D. */
  unavailable: "symbol" | "interval" | null;
  /** Tick-based calculation can be switched on (the symbol has ticks on this interval). */
  ticksSupported: boolean;
};

export interface FootprintApi {
  /** What setDataForType builds the footprints from (undefined on other chart types). */
  footprintSource: () => FootprintSource | undefined;
  footprintStatus: Accessor<FootprintStatus | null>;
  /** The chart's footprint settings (reactive). */
  footprintStyle: () => FootprintStyle;
}

/** How often the finest layer is read again (live bars may not reach it: no stream for that interval). */
const REFRESH_MS = 60_000;
/** Shortest time between two repaints for intrabar live data. */
const REPAINT_MS = 250;

const unitOf = (b: OHLC): IntrabarUnit => ({ time: b.time as number, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 });

export function createFootprint(cx: ChartCx): FootprintApi {
  const { appearance, currentTokens, hidden, onShownHooks, paneId, props } = cx;
  /** The footprint settings, read reactively (currentTokens does not track them). */
  const style = () => appearance().styles?.volFootprint ?? currentTokens().styles.volFootprint;
  let data: IntrabarData | null = null;
  const [status, setStatus] = createSignal<FootprintStatus | null>(null);
  const isFootprint = () => (props.chartType ?? "candle") === "volFootprint";
  const tickSlot = `${paneId}:footprint`;

  let repaintTimer: ReturnType<typeof setTimeout> | null = null;
  /** Draw the footprints again (the bars did not change: the series data is built again from them). */
  function repaint(now = false) {
    const run = () => {
      repaintTimer = null;
      if (!cx.series || cx.swapping || cx.activeType !== "volFootprint" || hidden()) return;
      cx.setSeriesData();
    };
    if (now) {
      if (repaintTimer) clearTimeout(repaintTimer);
      run();
    } else if (!repaintTimer) repaintTimer = setTimeout(run, REPAINT_MS);
  }
  onShownHooks.add(() => repaint(true));

  // The summary table, a pane under the chart while "Show summary info" is on with Table.
  let summary: FootprintSummaryPane | null = null;
  /** The chart the table was made on (a chart made again needs its own). */
  let summaryChart: unknown = null;
  const tableWanted = () => {
    const st = style();
    return isFootprint() && st.summary && st.summaryMode === "Table";
  };
  createEffect(() => {
    cx.chartReady();
    const want = tableWanted();
    const controller = cx.controller;
    const chart = cx.chart;
    if (!want || !controller || !chart) {
      if (summary && controller) controller.releasePane(FOOTPRINT_SUMMARY_ID);
      summary = null;
      return;
    }
    if (summary && summaryChart === chart) return;
    summaryChart = chart;
    summary = new FootprintSummaryPane(
      chart,
      currentTokens,
      () => ({
        volume: (v) => localNumber(volumeFormat(v, 0)),
        price: (v) => cx.series?.priceFormatter().format(v) ?? String(v),
      }),
      () => ((cx.series?.options() as { priceScaleId?: string } | undefined)?.priceScaleId === "left" ? "left" : "right"),
    );
    summary.setPaneIndex(controller.claimPaneFor(FOOTPRINT_SUMMARY_ID, summary));
    repaint(true);
  });
  onCleanup(() => {
    if (summary) cx.controller?.releasePane(FOOTPRINT_SUMMARY_ID);
    summary = null;
  });

  // Load the intrabar data when the chart, the data or the tick-based setting changes.
  createEffect(() => {
    const sym = props.symbol;
    const iv = cx.interval();
    const sess = cx.session();
    const tickCalc = style().tickData;
    data = null;
    setStatus(null);
    if (!isFootprint() || !sym) {
      setTickSubscription(null, tickSlot).catch(() => {});
      return;
    }
    // Known once the symbol's session is (a data plugin's intervals).
    const sessions = cachedSymbolSessions(sym);
    const ticksSupported = footprintTicksSupported(sym, iv);
    // A symbol without ticks has none on 1D either.
    const unavailable = tickCalc && !ticksSupported ? (footprintTicksSupported(sym, "1D") ? "interval" : "symbol") : null;
    const intervals = unavailable ? [] : footprintIntervals(sym, iv, tickCalc);
    const ticks = intervals[0] === "1T";
    setStatus({ intervals: [], loading: intervals.length > 0, ticks, incomplete: false, unavailable, ticksSupported });
    setTickSubscription(ticks ? sym : null, tickSlot).catch(() => {});
    if (!intervals.length) {
      repaint(true);
      return;
    }
    let alive = true;
    const spec = sessions?.spec(sess);
    const latestSession = () => {
      const now = serverNow() / 1000;
      return (spec?.currentOrPrevious(now)?.start ?? now - 86_400) * 1000;
    };
    const readLayer = async (interval: string): Promise<{ layer: IntrabarLayer; complete: boolean }> => {
      if (interval === "1T") {
        const r = await getTicksSince(sym, latestSession(), sess);
        return { layer: { interval, units: r.ticks.map((t) => ({ time: t.timeMs / 1000, open: t.price, high: t.price, low: t.price, close: t.price, volume: t.volume })) }, complete: r.complete };
      }
      const r = await getBars(sym, interval, sess, () => alive);
      return { layer: { interval, units: toOHLC(r.bars).map(unitOf) }, complete: true };
    };
    Promise.all(intervals.map((i) => readLayer(i).catch(() => ({ layer: { interval: i, units: [] }, complete: false }))))
      .then((read) => {
        if (!alive) return;
        const layers = read.map((r) => r.layer).filter((l) => l.units.length > 0);
        data = { layers, ticks, incomplete: ticks && !read[0].complete };
        unitsRead();
        setStatus({ intervals: layers.map((l) => l.interval), loading: false, ticks, incomplete: data.incomplete, unavailable: null, ticksSupported });
        repaint(true);
      });
    // The finest bars layer read again every minute (and when the tab is shown after that long).
    let lastRefresh = Date.now();
    const refresh = () => {
      const finest = data?.layers[0];
      if (!finest || data?.ticks || cx.swapping) return;
      lastRefresh = Date.now();
      getBars(sym, finest.interval, sess, () => alive)
        .then((r) => {
          if (!alive || data?.layers[0] !== finest) return;
          const fresh = toOHLC(r.bars).map(unitOf);
          const end = fresh.length ? fresh[fresh.length - 1].time : -Infinity;
          // Live bars newer than the read stay.
          finest.units = [...fresh, ...finest.units.filter((u) => u.time > end)];
          unitsRead();
          repaint();
        })
        .catch(() => { /* the next refresh tries again */ });
    };
    const timer = window.setInterval(() => {
      if (!hidden() && !document.hidden) refresh();
    }, REFRESH_MS);
    const onShow = () => {
      if (Date.now() - lastRefresh >= REFRESH_MS) refresh();
    };
    onShownHooks.add(onShow);
    onCleanup(() => {
      alive = false;
      window.clearInterval(timer);
      onShownHooks.delete(onShow);
    });
  });

  /** The live-volume baseline of the finest layer's last unit, and when that layer was read (UNIX seconds). */
  let unitVolBase: LiveVolumeBase | null = null;
  let unitsLoadedAt = 0;
  function unitsRead() {
    unitVolBase = null;
    unitsLoadedAt = serverNow() / 1000;
  }

  /** A live bar of the finest layer's interval: it extends that layer's last unit or adds one. */
  function onSubBar(bar: LiveBar) {
    const layer = data && !data.ticks ? data.layers[0] : null;
    if (!layer || !isFootprint()) return;
    const units = layer.units;
    const last = units[units.length - 1];
    // As the chart's own live bars.
    const merged = mergeLiveBar(last, bar, layer.interval, unitVolBase, { ...loadedSpan(props.symbol, unitsLoadedAt), todayVolume: () => 0 });
    if (!merged) return;
    unitVolBase = merged.volBase;
    if (merged.appended) units.push(merged.bar);
    else Object.assign(last, merged.bar);
    repaint();
  }

  let unlistenBars: UnlistenFn | null = null;
  let unlistenTicks: UnlistenFn | null = null;
  let disposed = false;
  onMount(() => {
    const finestInterval = () => (data && !data.ticks ? data.layers[0]?.interval : undefined) ?? "1";
    subscribeBars(() => (isFootprint() ? props.symbol : undefined), finestInterval, onSubBar, () => cx.session()).then((u) => {
      if (disposed) u();
      else unlistenBars = u;
    });
    onTicks((e) => {
      const layer = data?.ticks ? data.layers[0] : null;
      const sym = props.symbol;
      if (!layer || !sym || e.symbol.toUpperCase() !== sym.toUpperCase()) return;
      const spec = cachedSymbolSessions(sym)?.spec(cx.session());
      const units = layer.units;
      let added = false;
      for (const t of e.ticks) {
        if (t.timeMs === null || t.price === null) continue;
        const time = t.timeMs / 1000;
        if (spec && !spec.contains(Math.floor(time))) continue;
        if (units.length && time < units[units.length - 1].time) continue;
        units.push({ time, open: t.price, high: t.price, low: t.price, close: t.price, volume: t.volume ?? 0 });
        added = true;
      }
      if (added) repaint();
    }).then((u) => {
      if (disposed) u();
      else unlistenTicks = u;
    });
  });
  onCleanup(() => {
    disposed = true;
    unlistenBars?.();
    unlistenTicks?.();
    if (repaintTimer) clearTimeout(repaintTimer);
    setTickSubscription(null, tickSlot).catch(() => {});
  });

  function footprintSource(): FootprintSource | undefined {
    if (!isFootprint()) return undefined;
    const sym = props.symbol ?? "";
    const iv = cx.interval();
    const sess = cx.session();
    const sessions = cachedSymbolSessions(sym);
    const last = cx.raw[cx.raw.length - 1];
    const unit = parseInterval(iv)?.unit;
    const intraday = unit === "second" || unit === "minute" || unit === "hour";
    const spec = sessions?.spec(sess);
    return {
      key: `${sym}|${iv}|${sess}`,
      data,
      minTick: (last && sessions?.tickAt(last.close)) || sessions?.mintick || 0.01,
      barSecs: unit === "month" ? null : intervalSeconds(iv),
      dayOf: intraday && spec ? (t) => spec.tradingDay(t) : null,
      volumePrecision: 0,
      onBuilt: (items) => summary?.setItems(items, style()),
    };
  }

  return { footprintSource, footprintStatus: status, footprintStyle: style };
}
