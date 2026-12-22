/*
 * Chart-state registry — a narrow bridge that exposes per-symbol chart state
 * which otherwise lives trapped inside ChartView's closure (the latest bar and
 * the active indicators' current plot values).
 *
 * The alert engine (data/alert-engine.ts) needs these to evaluate indicator
 * conditions ("SMA crossing price") and to know a charted symbol's latest
 * price. ChartView registers a provider for its symbol on mount / symbol
 * change and unregisters it on cleanup. Several charts may show one symbol (two
 * intervals of it): bars come from the chart on the interval asked, the rest
 * from the chart registered last.
 *
 * Drawing operands are NOT here: drawings persist to kv per symbol
 * (window/drawings/persistence.ts), so the engine reads them directly and this
 * registry stays limited to the closure-only state.
 *
 * Indicator alerts therefore only evaluate while the symbol is charted — the
 * indicator values are computed by the chart. That's an accepted limit of the
 * frontend-first engine; price/drawing alerts have no such requirement.
 */
import type { IndicatorLegendRow } from "../window/chart/indicators/indicator-controller";

export type ChartStateProvider = {
  /** Latest bar close for this symbol, or null when no bars are loaded. */
  lastPrice: () => number | null;
  /** Open epoch ms of the latest (in-progress) bar, or null. */
  lastBarTime: () => number | null;
  /** Active indicator legend rows valued at the latest bar. */
  indicatorLegend: () => IndicatorLegendRow[];
  /** Interval id of the chart ("5", "1D"). */
  resolution: () => string;
  /** Session of the chart: "RTH" (regular hours) or "ETH" (extended). */
  session?: () => string;
  /** The chart's bars, oldest first (the last one is the forming bar). */
  bars: () => ChartBar[];
  /** The symbols compared on the chart (alert sources). */
  compares?: () => ChartCompareSource[];
  /** The chart is switching symbol or interval: its bars are still the previous series'. */
  loading?: () => boolean;
};

/** A symbol compared on a chart: full name, label "<description> (<exchange>)". */
export type ChartCompareSource = { id: string; symbol: string; label: string; hidden: boolean; last: number | null };

export type ChartBar = { time: number; open: number; high: number; low: number; close: number; volume?: number };

/** The charts showing each symbol, the one registered last first. */
const providers = new Map<string, ChartStateProvider[]>();

const chartsOf = (symbol: string): ChartStateProvider[] => providers.get(symbol.toUpperCase()) ?? [];

/** Adds a chart showing `symbol`; returns what removes it (that chart only). */
export function registerChartState(symbol: string, p: ChartStateProvider): () => void {
  const key = symbol.toUpperCase();
  providers.set(key, [p, ...chartsOf(key)]);
  return () => {
    const left = chartsOf(key).filter((x) => x !== p);
    if (left.length) providers.set(key, left);
    else providers.delete(key);
  };
}

/** The charts showing `symbol` on `resolution` (and on `session`, when given). */
const chartsOn = (symbol: string, resolution: string, session?: string): ChartStateProvider[] =>
  chartsOf(symbol).filter((p) => p.resolution() === resolution && (session === undefined || !p.session || p.session() === session));

/** Indicator legend rows for a symbol, or [] when it isn't charted. */
export function indicatorLegendFor(symbol: string): IndicatorLegendRow[] {
  return chartsOf(symbol)[0]?.indicatorLegend() ?? [];
}

/** The symbols compared on the chart of a symbol, or [] when it isn't charted. */
export function chartComparesFor(symbol: string): ChartCompareSource[] {
  return chartsOf(symbol)[0]?.compares?.() ?? [];
}

/** A single indicator plot value (`plot` = plotConfig index), or null when
 *  the study / plot / symbol is absent or the plot is hidden. With
 *  `resolution` (and `session`): on a chart showing the symbol that way. */
export function indicatorPlotValue(
  symbol: string,
  indicatorId: string,
  plot = 0,
  resolution?: string,
  session?: string,
): number | null {
  for (const p of resolution === undefined ? chartsOf(symbol) : chartsOn(symbol, resolution, session)) {
    const v = p.indicatorLegend().find((r) => r.id === indicatorId)?.plots.find((x) => x.index === plot)?.value;
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

/** Bars of a symbol charted on `resolution` (and on `session`, when given),
 *  or null when no chart shows it that way (or its bars are still loading). */
export function chartBars(symbol: string, resolution: string, session?: string): ChartBar[] | null {
  for (const p of chartsOn(symbol, resolution, session)) {
    const bars = p.loading?.() ? [] : p.bars();
    if (bars.length) return bars;
  }
  return null;
}

/** Latest charted price for a symbol, or null when it isn't charted. */
export function chartLastPrice(symbol: string): number | null {
  for (const p of chartsOf(symbol)) {
    const price = p.lastPrice();
    if (price !== null) return price;
  }
  return null;
}

/** Latest charted bar-open time (epoch ms) for a symbol, or null. */
export function chartLastBarTime(symbol: string): number | null {
  return chartsOf(symbol)[0]?.lastBarTime() ?? null;
}

/** Interval id of the chart showing a symbol, or null when it isn't charted. */
export function chartResolution(symbol: string): string | null {
  return chartsOf(symbol)[0]?.resolution() ?? null;
}

/** Session of the chart showing a symbol ("RTH" / "ETH"), or null when it
 *  isn't charted or does not tell. */
export function chartSession(symbol: string): string | null {
  return chartsOf(symbol)[0]?.session?.() ?? null;
}
