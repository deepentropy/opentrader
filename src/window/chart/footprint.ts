/*
 * Volume footprint (#426): each bar's buy and sell volume by price, from the
 * finest intrabar data the symbol has (reference app rules, read from its
 * help page and code):
 *
 *   • Intrabar data: ticks when tick-based calculation is on, else bars of the
 *     finest served interval under the chart's, then coarser ones further back
 *     ("the deeper into the chart's history, the higher the intrabar
 *     interval"). A bar takes the finest layer that covers its start; a bar no
 *     layer covers is a plain candle.
 *   • Side of the volume ("Up/down price volume"): a bar closing above its
 *     open is a buy, below a sell; at its open it is compared to the previous
 *     close, and keeps the previous side when equal. A tick (open = close) is
 *     compared to the previous price the same way. The first one is a buy.
 *   • A bar's volume spreads evenly over the rows its range covers; a tick's
 *     goes to its price's row.
 *   • Row size: Auto = 0.2 × the latest ATR(length) in ticks, Manual = ticks
 *     per row. Taken when the footprint is built (symbol, interval, inputs), not
 *     on each live update.
 *   • Imbalance: a row's buy volume against the sell volume of the row below,
 *     its sell volume against the buy volume of the row above; one when the
 *     larger is at least Imbalance % of the smaller.
 *   • Stacked levels: that many imbalances of one side on consecutive rows;
 *     each of their rows is projected right until a later bar trades through
 *     it. Unfinished auction: buy and sell volume both traded at the bar's high
 *     (or low) row, projected the same way.
 */
import type { Time } from "lightweight-charts";
import type { OHLC } from "./chart-types";
import { pocOf, valueArea } from "./profiles/vbp-engine";

/** One piece of intrabar data: a bar, or a tick (open = high = low = close). `time` in seconds (a tick's may have
 *  a fraction). */
export type IntrabarUnit = { time: number; open: number; high: number; low: number; close: number; volume: number };

/** Intrabar data of one interval (ticks: "1T"), time-ascending. It covers the chart from its first unit on. */
export type IntrabarLayer = { interval: string; units: IntrabarUnit[] };

/** What feeds the footprints: the layers, finest first. `ticks`: tick-based calculation. `incomplete`: the ticks do
 *  not reach the start of the latest session. */
export type IntrabarData = { layers: IntrabarLayer[]; ticks: boolean; incomplete: boolean };

export type FootprintInputs = {
  rowSize: "Auto" | "Manual";
  atrLength: number;
  ticksPerRow: number;
  showVA: boolean;
  vaPercent: number;
  imbalancePercent: number;
  stacked: boolean;
  stackedCount: number;
  ignoreZeros: boolean;
  minimalVolume: number;
  unfinishedAuction: boolean;
};

export type FootprintType = "Buy and sell" | "Delta" | "Total" | "Ladder";

/** Rows of the summary table (see FOOTPRINT_TABLE_ROWS). */
export type FootprintTableRow =
  | "volume" | "volumeChange" | "buy" | "buyPct" | "sell" | "sellPct" | "delta" | "deltaPct"
  | "minDelta" | "maxDelta" | "sessionCvd" | "poc" | "hlRange";

/** The chart settings of a footprint chart (Symbol tab): its candles, its inputs and how it is drawn. */
export type FootprintStyle = {
  prevClose: boolean;
  body: boolean; bodyUp: string; bodyDown: string;
  border: boolean; borderUp: string; borderDown: string;
  wick: boolean; wickUp: string; wickDown: string;
  tickData: boolean;
  inputs: FootprintInputs;
  display: "Cluster" | "Profile";
  type: FootprintType;
  /** Background colours: four (least to most volume) with the gradient, one without. */
  gradient: boolean;
  sellBg: string[];
  buyBg: string[];
  totalBg: string[];
  auctionHigh: string;
  auctionLow: string;
  poc: boolean;
  pocColor: string;
  summary: boolean;
  summaryMode: "Info box" | "Table";
  tableRows: FootprintTableRow[];
  highlight: boolean;
  highlightBuy: string;
  highlightSell: string;
};

export const DEFAULT_FOOTPRINT_INPUTS: FootprintInputs = {
  rowSize: "Auto", atrLength: 14, ticksPerRow: 100, showVA: true, vaPercent: 70,
  imbalancePercent: 300, stacked: false, stackedCount: 3, ignoreZeros: false, minimalVolume: 0, unfinishedAuction: false,
};

export type ImbalanceSide = "buy" | "sell" | "both";

/** One price row of a footprint: `price` is its bottom, the row spans one row size above it. */
export type FootprintLevel = { price: number; buy: number; sell: number; imbalance?: ImbalanceSide };

/** A bar's footprint. */
export type Footprint = {
  levels: FootprintLevel[];
  /** Bottom price of the point of control row. */
  poc: number;
  /** Value area: price of its top edge (VAH) and of its bottom edge (VAL). */
  vah: number;
  val: number;
  buy: number;
  sell: number;
  /** Lowest and highest running delta inside the bar. */
  minDelta: number;
  maxDelta: number;
  /** Interval of the data the footprint was built from. */
  interval: string;
};

/** A row projected right from bar `start` up to bar `end` (excluded side: the zone stops at that bar), or to the
 *  last bar while no later bar traded through it. */
export type FootprintZone = { start: number; end: number | null; price: number; kind: "buy" | "sell" | "both" | "high" | "low" };

/** Per-bar figures of the summary table. */
export type FootprintStats = {
  volume: number;
  volumeChange: number | null;
  buy: number;
  sell: number;
  delta: number;
  minDelta: number;
  maxDelta: number;
  sessionCvd: number;
  poc: number;
  hlRange: number;
};

export type FootprintItem = {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  fp?: Footprint;
  stats?: FootprintStats;
};

/** Everything a footprint chart draws. */
export type FootprintResult = {
  items: FootprintItem[];
  rowSize: number;
  stacked: FootprintZone[];
  auctions: FootprintZone[];
};

const EPS = 1e-9;

/** Side of each unit: +1 buy, -1 sell (see the header). */
export function unitSides(units: readonly IntrabarUnit[]): Int8Array {
  const out = new Int8Array(units.length);
  let side = 1;
  let prevClose: number | null = null;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.close > u.open) side = 1;
    else if (u.close < u.open) side = -1;
    else if (prevClose !== null && u.close > prevClose) side = 1;
    else if (prevClose !== null && u.close < prevClose) side = -1;
    out[i] = side;
    prevClose = u.close;
  }
  return out;
}

/** Latest ATR (Wilder) of `length` over the bars, or null with too few bars. */
export function latestAtr(bars: readonly OHLC[], length: number): number | null {
  const n = Math.max(1, Math.round(length));
  if (bars.length < 2) return null;
  let atr: number | null = null;
  let sum = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const pc = bars[i - 1].close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    if (atr === null) {
      sum += tr;
      if (i === n) atr = sum / n;
    } else atr = (atr * (n - 1) + tr) / n;
  }
  return atr ?? sum / (bars.length - 1);
}

/** Row size in price: Auto = max(1, round(0.2 × ATR / min tick)) ticks, Manual = ticks per row. */
export function footprintRowSize(bars: readonly OHLC[], inputs: FootprintInputs, minTick: number): number {
  const tick = minTick > 0 ? minTick : 0.01;
  if (inputs.rowSize === "Manual") return Math.max(1, Math.round(inputs.ticksPerRow)) * tick;
  const atr = latestAtr(bars, inputs.atrLength);
  const ticks = atr !== null && atr > 0 ? Math.max(1, Math.round((0.2 * atr) / tick)) : 1;
  return ticks * tick;
}

/** Row number of a price (the row whose bottom is at or under it). */
function rowOf(price: number, rowSize: number): number {
  return Math.floor(price / rowSize + EPS);
}

/** Bottom price of row `k`, rounded to cut the float noise of k × size. */
function rowPrice(k: number, rowSize: number): number {
  return Number((k * rowSize).toPrecision(12));
}

/** The footprint of bar `bar` from its units [from, to) of a layer. Null when they hold no volume. */
export function barFootprint(
  bar: OHLC,
  units: readonly IntrabarUnit[],
  sides: Int8Array,
  from: number,
  to: number,
  rowSize: number,
  inputs: FootprintInputs,
  interval: string,
): Footprint | null {
  if (to <= from) return null;
  let lowK = rowOf(bar.low, rowSize);
  let highK = rowOf(bar.high, rowSize);
  // Units outside the bar's range (a bar reloaded since) widen it rather than vanish.
  for (let i = from; i < to; i++) {
    lowK = Math.min(lowK, rowOf(units[i].low, rowSize));
    highK = Math.max(highK, rowOf(units[i].high, rowSize));
  }
  const rows = highK - lowK + 1;
  const buy = new Float64Array(rows);
  const sell = new Float64Array(rows);
  let cum = 0;
  let minDelta = Infinity;
  let maxDelta = -Infinity;
  let totalBuy = 0;
  let totalSell = 0;
  for (let i = from; i < to; i++) {
    const u = units[i];
    const v = u.volume;
    if (!(v > 0)) continue;
    const lo = rowOf(u.low, rowSize) - lowK;
    const hi = rowOf(u.high, rowSize) - lowK;
    const w = v / (hi - lo + 1);
    const into = sides[i] > 0 ? buy : sell;
    for (let k = lo; k <= hi; k++) into[k] += w;
    if (sides[i] > 0) totalBuy += v;
    else totalSell += v;
    cum += sides[i] * v;
    minDelta = Math.min(minDelta, cum);
    maxDelta = Math.max(maxDelta, cum);
  }
  if (totalBuy + totalSell <= 0) return null;
  const total = Array.from({ length: rows }, (_, k) => buy[k] + sell[k]);
  const levels: FootprintLevel[] = total.map((_, k) => ({ price: rowPrice(lowK + k, rowSize), buy: buy[k], sell: sell[k] }));
  markImbalances(levels, inputs);
  const pocK = pocOf(total);
  const [vaLo, vaHi] = valueArea(total, pocK, inputs.vaPercent);
  return {
    levels,
    poc: levels[pocK].price,
    vah: rowPrice(lowK + vaHi + 1, rowSize),
    val: levels[vaLo].price,
    buy: totalBuy,
    sell: totalSell,
    minDelta,
    maxDelta,
    interval,
  };
}

/** Whether `big` against `small` is an imbalance (see the header). */
function isImbalance(big: number, small: number, inputs: FootprintInputs): boolean {
  if (!(big > small)) return false;
  if (inputs.ignoreZeros && (big === 0 || small === 0)) return false;
  if (big < inputs.minimalVolume) return false;
  return big >= (inputs.imbalancePercent / 100) * small;
}

/** Mark the rows of a footprint that hold a buy and/or sell imbalance. */
export function markImbalances(levels: FootprintLevel[], inputs: FootprintInputs): void {
  for (let k = 0; k < levels.length; k++) {
    const l = levels[k];
    const buyImb = k > 0 && isImbalance(l.buy, levels[k - 1].sell, inputs);
    const sellImb = k < levels.length - 1 && isImbalance(l.sell, levels[k + 1].buy, inputs);
    l.imbalance = buyImb && sellImb ? "both" : buyImb ? "buy" : sellImb ? "sell" : undefined;
  }
}

function seconds(t: Time): number {
  return typeof t === "number" ? t : 0;
}

/** First index of `units` at or after time `t` (binary search). */
function firstAtOrAfter(units: readonly IntrabarUnit[], t: number): number {
  let lo = 0;
  let hi = units.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (units[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** End of each chart bar: the next bar's start, at most `barSecs` after its own (no bar takes the units of a gap
 *  between sessions); the last bar's: `barSecs` after it, else open-ended. */
function barEnds(raw: readonly OHLC[], barSecs: number | null): number[] {
  return raw.map((b, i) => {
    const t = seconds(b.time);
    const next = i + 1 < raw.length ? seconds(raw[i + 1].time) : Infinity;
    return barSecs ? Math.min(next, t + barSecs) : next;
  });
}

/** Rows a stacked imbalance of `count` levels covers in one footprint, with their side. */
function stackedRows(levels: readonly FootprintLevel[], count: number): { price: number; kind: "buy" | "sell" | "both" }[] {
  const need = Math.max(1, Math.round(count));
  const out = new Map<number, { price: number; kind: "buy" | "sell" | "both" }>();
  for (const side of ["buy", "sell"] as const) {
    let run: number[] = [];
    const flush = () => {
      if (run.length >= need) {
        for (const k of run) {
          const had = out.get(k);
          out.set(k, { price: levels[k].price, kind: had && had.kind !== side ? "both" : side });
        }
      }
      run = [];
    };
    for (let k = 0; k < levels.length; k++) {
      const imb = levels[k].imbalance;
      if (imb === side || imb === "both") run.push(k);
      else flush();
    }
    flush();
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

/** The first bar after `start` that traded through the row [price, price + rowSize), or null. */
function crossedAt(raw: readonly OHLC[], start: number, price: number, rowSize: number): number | null {
  const top = price + rowSize;
  for (let j = start + 1; j < raw.length; j++) if (raw[j].low < top - EPS && raw[j].high >= price - EPS) return j;
  return null;
}

/** Trading day key of a bar time, for the session cumulative delta. */
export type DayOf = (sec: number) => number;

/** Footprints already built, by bar time: one is built again only when its bar or its units changed. The caller
 *  starts a new one when the data, the inputs or the row size change. */
export type FootprintCache = Map<number, { sig: string; fp: Footprint | null }>;

/**
 * Footprints of the chart bars `raw` from the intrabar `data`. `barSecs`: the chart interval in seconds (null for
 * months). `dayOf`: the trading day of a time, when the chart is intraday (the session CVD restarts each day);
 * null: each bar is its own period.
 */
export function buildFootprints(
  raw: readonly OHLC[],
  data: IntrabarData | null,
  inputs: FootprintInputs,
  rowSize: number,
  barSecs: number | null,
  dayOf: DayOf | null,
  cache?: FootprintCache,
): FootprintResult {
  const items: FootprintItem[] = raw.map((r) => ({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close }));
  const result: FootprintResult = { items, rowSize, stacked: [], auctions: [] };
  if (!data || data.layers.length === 0 || raw.length === 0 || !(rowSize > 0)) return result;
  const layers = data.layers.filter((l) => l.units.length > 0).map((l) => ({ ...l, sides: unitSides(l.units) }));
  if (!layers.length) return result;
  const ends = barEnds(raw, barSecs);
  for (let i = 0; i < raw.length; i++) {
    const t = seconds(raw[i].time);
    for (const l of layers) {
      // Bars layers cover from their first bar; ticks cover any bar they reach.
      if (!data.ticks && l.units[0].time > t + EPS) continue;
      const from = firstAtOrAfter(l.units, t);
      const to = firstAtOrAfter(l.units, ends[i]);
      const last = to > from ? l.units[to - 1] : null;
      // The units' sides depend on the unit before them too.
      const sig = `${l.interval}|${from}|${to}|${raw[i].high}|${raw[i].low}|${last?.close}|${last?.volume}|${last?.high}|${last?.low}|${from > 0 ? l.sides[from - 1] : 0}`;
      const had = cache?.get(t);
      const fp = had && had.sig === sig ? had.fp : barFootprint(raw[i], l.units, l.sides, from, to, rowSize, inputs, l.interval);
      cache?.set(t, { sig, fp });
      if (fp) items[i].fp = fp;
      break;
    }
  }
  addStats(raw, items, dayOf);
  for (let i = 0; i < items.length; i++) {
    const fp = items[i].fp;
    if (!fp) continue;
    if (inputs.stacked) {
      for (const r of stackedRows(fp.levels, inputs.stackedCount)) {
        result.stacked.push({ start: i, end: crossedAt(raw, i, r.price, rowSize), price: r.price, kind: r.kind });
      }
    }
    if (inputs.unfinishedAuction) {
      const top = fp.levels[fp.levels.length - 1];
      const bottom = fp.levels[0];
      if (top.buy > 0 && top.sell > 0) result.auctions.push({ start: i, end: crossedAt(raw, i, top.price, rowSize), price: top.price, kind: "high" });
      if (bottom.buy > 0 && bottom.sell > 0) result.auctions.push({ start: i, end: crossedAt(raw, i, bottom.price, rowSize), price: bottom.price, kind: "low" });
    }
  }
  return result;
}

/** The summary figures of each bar with a footprint. */
function addStats(raw: readonly OHLC[], items: FootprintItem[], dayOf: DayOf | null): void {
  let prevVolume: number | null = null;
  let cvd = 0;
  let day: number | null = null;
  for (let i = 0; i < items.length; i++) {
    const fp = items[i].fp;
    const t = seconds(raw[i].time);
    const d = dayOf ? dayOf(t) : t;
    if (d !== day) {
      cvd = 0;
      day = d;
    }
    if (!fp) {
      prevVolume = null;
      continue;
    }
    const volume = fp.buy + fp.sell;
    const delta = fp.buy - fp.sell;
    cvd += delta;
    items[i].stats = {
      volume,
      volumeChange: prevVolume ? ((volume - prevVolume) / prevVolume) * 100 : null,
      buy: fp.buy,
      sell: fp.sell,
      delta,
      minDelta: fp.minDelta,
      maxDelta: fp.maxDelta,
      sessionCvd: cvd,
      poc: fp.poc,
      hlRange: raw[i].high - raw[i].low,
    };
    prevVolume = volume;
  }
}
