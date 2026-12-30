/*
 * Custom-series renderers for the chart types lightweight-charts has no
 * built-in for: Kagi, Point & Figure, HLC Area, Volume Candles, and Hi-Lo
 * (Volume footprint: footprint-view.ts; Session volume profile and TPO: their
 * studies draw them, view/profile-type.ts, over the series of series-views.ts).
 *
 * Data honesty:
 *   • kagi / pnf     — pure close-price transforms (reversal/box from ATR,
 *                      like the Renko transform); synthetic index time axis.
 *   • hlcArea        — HLC Area: high + low lines with a band fill
 *                      between them and the close line on top.
 *   • volCandles     — Volume Candles: standard candles whose BODY WIDTH
 *                      follows the bar's volume weight (volume-widths.ts).
 *   • hilo           — High-Low: per-bar high↔low column + close tick,
 *                      coloured by close vs the previous close, with H/L value
 *                      labels at wide bar spacing.
 */
import type {
  CustomSeriesPricePlotValues,
  ICustomSeriesPaneRenderer,
  ICustomSeriesPaneView,
  PaneRendererCustomData,
  PriceToCoordinateConverter,
  Time,
} from "lightweight-charts";
import { customSeriesDefaultOptions, type CustomSeriesOptions } from "lightweight-charts";
import type { ChartTokens } from "./chart-tokens";
import type { OHLC } from "./chart-types";
import type { KagiItem, PnfItem } from "../../data/bars/series-transforms";
import { volumeHalfWidth, volumeWidthFactor } from "./volume-widths";
import { dashFor, withMedia, type DrawTarget } from "./canvas-util";
export type { KagiItem, PnfItem } from "../../data/bars/series-transforms";


/** The bars the library placed this frame: [visibleRange.from, to). The
 *  others keep the x of an older frame (or none), so drawing them piles stale
 *  bars up after a scroll-back prepend; `xOf` places any bar from its logical
 *  index (bars sit one bar spacing apart). Null when nothing is in view. */
export function visibleBars<T>(data: PaneRendererCustomData<Time, T & { time: Time }>): {
  from: number;
  to: number;
  xOf: (i: number) => number;
} | null {
  const r = data.visibleRange;
  if (!r || r.to <= r.from || r.from < 0 || r.from >= data.bars.length) return null;
  const to = Math.min(r.to, data.bars.length);
  const a = data.bars[r.from];
  return { from: r.from, to, xOf: (i: number) => a.x + (data.bars[i].time - a.time) * data.barSpacing };
}

// ── Kagi ────────────────────────────────────────────────────────────────────

export class KagiPaneView implements ICustomSeriesPaneView<Time, KagiItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, KagiItem> | null = null;
  constructor(private tokens: ChartTokens) {}
  priceValueBuilder(item: KagiItem): CustomSeriesPricePlotValues {
    return [Math.min(item.start, item.end), Math.max(item.start, item.end), item.end];
  }
  isWhitespace(d: KagiItem | { time: Time }): d is { time: Time } {
    return !("end" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        const vis = data ? visibleBars(data) : null;
        if (!data || !vis) return;
        withMedia(target, ({ context: ctx }) => {
          const st = this.tokens.styles.kagi;
          let proj = false;
          const stroke = (yang: boolean) => {
            ctx.strokeStyle = yang ? (proj ? st.projUp : st.up) : (proj ? st.projDown : st.down);
            ctx.lineWidth = yang ? 2.5 : 1;
          };
          for (let i = vis.from; i < vis.to; i++) {
            const bar = data.bars[i];
            const x = vis.xOf(i);
            const d = bar.originalData;
            proj = d.proj;
            // Horizontal connector from the previous column at its end price.
            if (i > 0) {
              const prev = data.bars[i - 1];
              const y = ptc(prev.originalData.end);
              if (y != null) {
                stroke(prev.originalData.segments[prev.originalData.segments.length - 1].yang);
                ctx.beginPath();
                ctx.moveTo(vis.xOf(i - 1), y);
                ctx.lineTo(x, y);
                ctx.stroke();
              }
            }
            for (const seg of d.segments) {
              const y0 = ptc(seg.from);
              const y1 = ptc(seg.to);
              if (y0 == null || y1 == null) continue;
              stroke(seg.yang);
              ctx.beginPath();
              ctx.moveTo(x, y0);
              ctx.lineTo(x, y1);
              ctx.stroke();
            }
          }
        });
      },
      update: (data: PaneRendererCustomData<Time, KagiItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, KagiItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, KagiItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}

// ── Point & Figure ──────────────────────────────────────────────────────────

export class PnfPaneView implements ICustomSeriesPaneView<Time, PnfItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, PnfItem> | null = null;
  constructor(private tokens: ChartTokens) {}
  priceValueBuilder(item: PnfItem): CustomSeriesPricePlotValues {
    const lo = Math.min(item.min, item.extra?.top ?? item.min) - item.box;
    const hi = Math.max(item.max, item.extra?.top ?? item.max);
    return [lo, hi, item.kind === "x" ? item.max : item.min];
  }
  isWhitespace(d: PnfItem | { time: Time }): d is { time: Time } {
    return !("box" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        const vis = data ? visibleBars(data) : null;
        if (!data || !vis) return;
        withMedia(target, ({ context: ctx }) => {
          const halfW = Math.max(2, Math.min(data.barSpacing * 0.4, 14));
          ctx.lineWidth = 1.5;
          const st = this.tokens.styles.pnf;
          const drawBox = (x: number, top: number, box: number, kind: "x" | "o", proj: boolean) => {
            const yTop = ptc(top);
            const yBot = ptc(top - box);
            if (yTop == null || yBot == null) return;
            ctx.strokeStyle = kind === "x" ? (proj ? st.projUp : st.up) : (proj ? st.projDown : st.down);
            const cy = (yTop + yBot) / 2;
            const halfH = Math.abs(yBot - yTop) / 2;
            const r = Math.min(halfW, Math.max(1.5, halfH * 0.8));
            ctx.beginPath();
            if (kind === "x") {
              ctx.moveTo(x - r, cy + r);
              ctx.lineTo(x + r, cy - r);
              ctx.moveTo(x - r, cy - r);
              ctx.lineTo(x + r, cy + r);
            } else {
              ctx.arc(x, cy, r, 0, Math.PI * 2);
            }
            ctx.stroke();
          };
          for (let i = vis.from; i < vis.to; i++) {
            const d = data.bars[i].originalData;
            const x = vis.xOf(i);
            for (let p = d.min; p <= d.max + 1e-9; p += d.box) drawBox(x, p, d.box, d.kind, d.proj);
            if (d.extra) drawBox(x, d.extra.top, d.box, d.extra.kind, d.proj);
          }
        });
      },
      update: (data: PaneRendererCustomData<Time, PnfItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, PnfItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, PnfItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}

// ── HLC Area ────────────────────────────────────────────────────────────────

export type HlcAreaItem = {
  time: Time;
  high: number;
  low: number;
  close: number;
};

/** Pass-through of the loaded bars' H/L/C (no transform — the type is a pure
 *  rendering variant of the source series). */
export function toHlcArea(raw: OHLC[]): HlcAreaItem[] {
  return raw.map((r) => ({ time: r.time, high: r.high, low: r.low, close: r.close }));
}

/** HLC Area (hlcAreaStyle): high / low / close lines, the band between
 *  high and close filled with highCloseFillColor and the band between close
 *  and low with closeLowFillColor; high and low lines can be hidden. */
export class HlcAreaPaneView implements ICustomSeriesPaneView<Time, HlcAreaItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, HlcAreaItem> | null = null;
  constructor(private tokens: ChartTokens) {}
  priceValueBuilder(item: HlcAreaItem): CustomSeriesPricePlotValues {
    return [item.low, item.high, item.close];
  }
  isWhitespace(d: HlcAreaItem | { time: Time }): d is { time: Time } {
    return !("close" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        const vis = data ? visibleBars(data) : null;
        if (!data || !vis || data.bars.length < 2) return;
        const st = this.tokens.styles.hlcArea;
        withMedia(target, ({ context: ctx }) => {
          const bars: { x: number; originalData: HlcAreaItem }[] = [];
          for (let i = Math.max(0, vis.from - 1); i < Math.min(data.bars.length, vis.to + 1); i++) {
            bars.push({ x: vis.xOf(i), originalData: data.bars[i].originalData });
          }
          const band = (a: (d: HlcAreaItem) => number, b: (d: HlcAreaItem) => number, color: string) => {
            ctx.beginPath();
            let started = false;
            for (const bar of bars) {
              const y = ptc(a(bar.originalData));
              if (y == null) continue;
              if (!started) { ctx.moveTo(bar.x, y); started = true; } else ctx.lineTo(bar.x, y);
            }
            for (let i = bars.length - 1; i >= 0; i--) {
              const y = ptc(b(bars[i].originalData));
              if (y != null) ctx.lineTo(bars[i].x, y);
            }
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
          };
          band((d) => d.high, (d) => d.close, st.fillTop);
          band((d) => d.close, (d) => d.low, st.fillBottom);
          const polyline = (pick: (d: HlcAreaItem) => number, spec: { color: string; width: number; style: number }) => {
            ctx.beginPath();
            let open = false;
            for (const bar of bars) {
              const y = ptc(pick(bar.originalData));
              if (y == null) { open = false; continue; }
              if (!open) { ctx.moveTo(bar.x, y); open = true; } else ctx.lineTo(bar.x, y);
            }
            ctx.strokeStyle = spec.color;
            ctx.lineWidth = spec.width;
            ctx.setLineDash(dashFor(spec.style, spec.width));
            ctx.lineJoin = "round";
            ctx.stroke();
            ctx.setLineDash([]);
          };
          if (st.high.on) polyline((d) => d.high, st.high);
          if (st.low.on) polyline((d) => d.low, st.low);
          polyline((d) => d.close, st.close);
        });
      },
      update: (data: PaneRendererCustomData<Time, HlcAreaItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, HlcAreaItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, HlcAreaItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}

// ── Volume candles ──────────────────────────────────────────────────────────

export type VolCandleItem = {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  prevClose: number | null;
};

export function toVolCandles(raw: OHLC[]): VolCandleItem[] {
  return raw.map((r, i) => ({
    time: r.time,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume ?? 0,
    prevClose: i > 0 ? raw[i - 1].close : null,
  }));
}

/** Volume Candles: standard OHLC candles whose BODY WIDTH follows the bar's
 *  volume weight among the bars on screen (volume-widths.ts). Wick + colours
 *  as normal candles. */
export class VolCandlePaneView implements ICustomSeriesPaneView<Time, VolCandleItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, VolCandleItem> | null = null;
  constructor(private tokens: ChartTokens) {}
  priceValueBuilder(item: VolCandleItem): CustomSeriesPricePlotValues {
    return [item.low, item.high, item.close];
  }
  isWhitespace(d: VolCandleItem | { time: Time }): d is { time: Time } {
    return !("close" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        const vis = data ? visibleBars(data) : null;
        if (!data || !vis) return;
        withMedia(target, ({ context: ctx, mediaSize }) => {
          // The bars on screen weigh the widths (the Volume columns read the same ones).
          const onScreen: number[] = [];
          for (let i = vis.from; i < vis.to; i++) {
            const x = vis.xOf(i);
            if (x >= 0 && x <= mediaSize.width) onScreen.push(data.bars[i].originalData.volume);
          }
          const factor = volumeWidthFactor(onScreen);
          const st = this.tokens.styles.volCandles;
          for (let i = vis.from; i < vis.to; i++) {
            const bar = { x: vis.xOf(i) };
            const d = data.bars[i].originalData;
            // "Color bars based on previous close": direction vs the previous
            // bar's close instead of the bar's own open.
            const up = st.prevClose && d.prevClose != null ? d.close >= d.prevClose : d.close >= d.open;
            const yH = ptc(d.high);
            const yL = ptc(d.low);
            const yO = ptc(d.open);
            const yC = ptc(d.close);
            if (yH == null || yL == null || yO == null || yC == null) continue;
            if (st.wick) {
              ctx.strokeStyle = up ? st.wickUp : st.wickDown;
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(bar.x, yH);
              ctx.lineTo(bar.x, yL);
              ctx.stroke();
            }
            const half = volumeHalfWidth(data.barSpacing, factor(d.volume));
            const top = Math.min(yO, yC);
            const h = Math.max(1, Math.abs(yC - yO));
            if (st.body) {
              ctx.fillStyle = up ? st.bodyUp : st.bodyDown;
              ctx.fillRect(bar.x - half, top, half * 2, h);
            }
            if (st.border) {
              ctx.strokeStyle = up ? st.borderUp : st.borderDown;
              ctx.lineWidth = 1;
              ctx.strokeRect(bar.x - half + 0.5, top + 0.5, Math.max(0, half * 2 - 1), Math.max(0, h - 1));
            }
          }
        });
      },
      update: (data: PaneRendererCustomData<Time, VolCandleItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, VolCandleItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, VolCandleItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}

// ── Hi-Lo ───────────────────────────────────────────────────────────────────

export type HiLoItem = {
  time: Time;
  high: number;
  low: number;
  close: number;
};

export function toHiLo(raw: OHLC[]): HiLoItem[] {
  return raw.map((r) => ({ time: r.time, high: r.high, low: r.low, close: r.close }));
}

/** High-Low: a candle whose body
 *  spans high to low, width 0.4 x bar spacing, body / border in the style
 *  colours (no direction colouring, no close tick), and the high / low
 *  values printed above / below once the bar spacing exceeds 5 px; font
 *  size = the largest 7-36 px that fits the bar spacing - 2 (shown from
 *  8 px), padding 0.4 x font size. */
export class HiLoPaneView implements ICustomSeriesPaneView<Time, HiLoItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, HiLoItem> | null = null;
  /** Widest high / low label shape ("000.00") of the data set, cached. */
  private labelCache = { key: "", text: "" };
  private longestLabel(bars: readonly { time: number; originalData: HiLoItem }[]): string {
    const key = `${bars.length}:${bars[0]?.time}:${bars[bars.length - 1]?.time}`;
    if (this.labelCache.key === key) return this.labelCache.text;
    let longest = "";
    for (const bar of bars) {
      for (const v of [bar.originalData.high, bar.originalData.low]) {
        const t = this.format(v).replace(/[0-9]/g, "0");
        if (t.length > longest.length) longest = t;
      }
    }
    this.labelCache = { key, text: longest };
    return longest;
  }
  constructor(private tokens: ChartTokens, private format: (p: number) => string = (p) => p.toFixed(2)) {}
  priceValueBuilder(item: HiLoItem): CustomSeriesPricePlotValues {
    return [item.low, item.high, item.close];
  }
  isWhitespace(d: HiLoItem | { time: Time }): d is { time: Time } {
    return !("close" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        const vis = data ? visibleBars(data) : null;
        if (!data || !vis) return;
        const st = this.tokens.styles.hilo;
        const family = this.tokens.fontFamily;
        withMedia(target, ({ context: ctx }) => {
          const w = Math.max(1, Math.round(0.4 * data.barSpacing));
          let fontSize = 0;
          if (st.labels && data.barSpacing > 5) {
            const longest = this.longestLabel(data.bars);
            const room = Math.floor(data.barSpacing) - 2;
            for (let f = 36; f >= 7; f--) {
              ctx.font = f + "px " + family;
              if (ctx.measureText(longest).width <= room) { fontSize = f; break; }
            }
          }
          for (let i = vis.from; i < vis.to; i++) {
            const bar = { x: vis.xOf(i) };
            const d = data.bars[i].originalData;
            const yH = ptc(d.high);
            const yL = ptc(d.low);
            if (yH == null || yL == null) continue;
            const top = Math.round(Math.min(yH, yL));
            const bottom = Math.round(Math.max(yH, yL));
            const left = Math.round(bar.x - w / 2);
            if (st.body) {
              ctx.fillStyle = st.bodyColor;
              ctx.fillRect(left, top, w, Math.max(1, bottom - top));
            }
            if (st.border) {
              ctx.strokeStyle = st.borderColor;
              ctx.lineWidth = 1;
              ctx.strokeRect(left + 0.5, top + 0.5, Math.max(0, w - 1), Math.max(0, bottom - top - 1));
            }
            if (fontSize >= 8) {
              ctx.font = fontSize + "px " + family;
              ctx.fillStyle = st.labelColor;
              ctx.textAlign = "center";
              const pad = 0.4 * fontSize;
              ctx.textBaseline = "alphabetic";
              ctx.fillText(this.format(d.high), Math.round(bar.x), top - pad);
              ctx.textBaseline = "top";
              ctx.fillText(this.format(d.low), Math.round(bar.x), bottom + pad);
            }
          }
        });
      },
      update: (data: PaneRendererCustomData<Time, HiLoItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, HiLoItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, HiLoItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}
