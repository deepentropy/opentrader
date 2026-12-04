/*
 * A small chart window: the candles and the volume of one symbol on a short interval, live. A plain chart, without
 * the studies and drawings of a chart tab ("Open on a chart tab" shows the symbol there).
 */
import { createEffect, on, onCleanup, onMount } from "solid-js";
import { CandlestickSeries, HistogramSeries, createChart, type IChartApi, type ISeriesApi, type TickMarkType, type Time, type UTCTimestamp } from "lightweight-charts";
import { getBars, setLiveSymbol, subscribeBars, type LiveBar } from "../../data/datafeed";
import { timezone } from "../../data/chart-timezone";
import { displayTimeZone } from "../../data/session/symbol-sessions";
import { formatAxisTime, formatTick } from "../chart/view/helpers";

type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number };

const cssVar = (name: string, fallback: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** A colour with an alpha (hex colours; others are kept as they are). */
function faded(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  return m ? `#${m[1]}${Math.round(alpha * 255).toString(16).padStart(2, "0")}` : color;
}

/** The last bar with a live bar of its bucket taken in, or the live bar as a new one; null when it is older than the
 *  last bar. A minute's or a day's live bar carries the bucket's whole volume; a wider bucket only sees the current
 *  minute's, so it keeps the largest it saw. */
export function mergedBar(last: Bar | undefined, live: LiveBar & { volumeIsIncrement?: boolean }, interval: string): Bar | null {
  if (!last || live.time > last.time) return { time: live.time, open: live.open, high: live.high, low: live.low, close: live.close, volume: live.volume };
  if (live.time < last.time) return null;
  const volume = live.volumeIsIncrement ? last.volume + live.volume : interval === "1" || interval === "1D" ? live.volume : Math.max(last.volume, live.volume);
  return { time: last.time, open: last.open, high: Math.max(last.high, live.high), low: Math.min(last.low, live.low), close: live.close, volume };
}

export function ChartWindow(props: { symbol: string | undefined; interval: string; slot: string; theme: "dark" | "light" }) {
  let box: HTMLDivElement | undefined;
  let chart: IChartApi | undefined;
  let candles: ISeriesApi<"Candlestick"> | undefined;
  let volume: ISeriesApi<"Histogram"> | undefined;
  let bars: Bar[] = [];
  /** Counts the loads: an answer for an earlier symbol or interval is dropped. */
  let load = 0;
  const intraday = () => props.interval !== "1D";
  const session = () => (intraday() ? "ETH" : "RTH");
  const zone = () => displayTimeZone(timezone().label, timezone().label === "Exchange" ? "America/New_York" : timezone().iana, props.symbol);
  const colors = () => ({ up: cssVar("--ot-chart-up", "#089981"), down: cssVar("--ot-chart-down", "#f23645"), text: cssVar("--ot-chart-text", "#787b86") });
  const volumePoint = (b: Bar) => ({ time: b.time as UTCTimestamp, value: b.volume, color: faded(b.close >= b.open ? colors().up : colors().down, 0.45) });

  const paint = () => {
    if (!chart || !candles) return;
    const c = colors();
    const grid = cssVar("--color-border-primary-neutral-light", "#2a2e39");
    chart.applyOptions({
      layout: { background: { color: "transparent" }, textColor: c.text, attributionLogo: false, fontSize: 11 },
      grid: { vertLines: { color: faded(grid, 0.5) }, horzLines: { color: faded(grid, 0.5) } },
    });
    candles.applyOptions({ upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down, wickUpColor: c.up, wickDownColor: c.down });
    if (bars.length) volume?.setData(bars.map(volumePoint));
  };

  onMount(() => {
    if (!box) return;
    chart = createChart(box, {
      autoSize: true,
      // The colours come with `paint`; the library's logo is decided here only.
      layout: { attributionLogo: false },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 3 },
      crosshair: { mode: 0 },
      // The times of the chart tabs: the zone the user picked for charts, the symbol's exchange by default.
      localization: { timeFormatter: (t: Time) => formatAxisTime(t as UTCTimestamp, zone(), intraday(), false) },
    });
    chart.applyOptions({ timeScale: { tickMarkFormatter: (t: Time, type: TickMarkType) => formatTick(t as UTCTimestamp, type, zone(), {}, intraday()) } });
    candles = chart.addSeries(CandlestickSeries, { priceLineVisible: true, lastValueVisible: true });
    volume = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "", lastValueVisible: false, priceLineVisible: false });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    paint();

    let off: (() => void) | undefined;
    let gone = false;
    void subscribeBars(
      () => props.symbol,
      () => props.interval,
      (live) => {
        const next = mergedBar(bars[bars.length - 1], live, props.interval);
        // The history is still loading: it brings this bar.
        if (!next || !bars.length) return;
        if (next.time === bars[bars.length - 1].time) bars[bars.length - 1] = next;
        else bars.push(next);
        candles?.update({ time: next.time as UTCTimestamp, open: next.open, high: next.high, low: next.low, close: next.close });
        volume?.update(volumePoint(next));
      },
      session,
    ).then((un) => {
      if (gone) un();
      else off = un;
    });
    onCleanup(() => {
      gone = true;
      load++;
      off?.();
      void setLiveSymbol(null, props.slot).catch(() => undefined);
      chart?.remove();
      chart = undefined;
    });
  });

  // The symbol's bars stream in this window's own slot, next to the chart tabs' ones.
  createEffect(
    on(
      () => props.symbol,
      (symbol) => void setLiveSymbol(symbol ?? null, props.slot).catch((e) => console.warn("[desk] live bars failed:", e)),
    ),
  );

  createEffect(
    on([() => props.symbol, () => props.interval], ([symbol, interval]) => {
      const mine = ++load;
      bars = [];
      candles?.setData([]);
      volume?.setData([]);
      if (!symbol) return;
      getBars(symbol, interval, session(), () => mine === load)
        .then((r) => {
          if (mine !== load || !candles) return;
          bars = r.bars.flatMap((b) =>
            b.open == null || b.high == null || b.low == null || b.close == null
              ? []
              : [{ time: b.time as number, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 }],
          );
          candles.setData(bars.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
          volume?.setData(bars.map(volumePoint));
          // The last bars at a readable width, the newest at the right.
          const to = bars.length - 1 + 3;
          chart?.timeScale().setVisibleLogicalRange({ from: to - Math.max(40, Math.floor((box?.clientWidth ?? 400) / 7)), to });
        })
        .catch((e) => console.warn(`[desk] ${symbol} bars: ${e}`));
    }),
  );

  // A theme change repaints with the new colours.
  createEffect(
    on(
      () => props.theme,
      () => paint(),
      { defer: true },
    ),
  );

  return <div ref={box} class="desk-chart" />;
}
