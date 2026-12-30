/*
 * Datafeed resolutions — which interval ids the feed serves and how: the
 * interval tables (seconds, minutes, daily family) with their lookbacks, the
 * sizes a symbol's own source serves or builds, the intrabar data of a
 * footprint and the interval labels. Re-exported by ./datafeed, the front door.
 */
import { dailyOnly, hasLiveData, splitSymbol } from "./symbol-name";
import { providerCapabilities, providerServes } from "./providers/capabilities";
import { cachedSymbolSessions, type SymbolSessions } from "./session";
import type { AggregatePeriod } from "./bars/chart-aggregate";
import { isLocalSymbol, localSeriesMeta, localServesResolution } from "./local-series";
import { builtFromServed, finestServed, intervalKind, intervalSeconds, parseInterval, servedMinuteSizes } from "./interval";
import { tickCount } from "./tick-bars";
import { translateWith } from "../i18n/translator";

// ── Resolution map ────────────────────────────────────────────────────────
// The canonical routing table: an interval id → which source serves it and
// how much history to pull. This was previously inlined in ChartView; it is
// the heart of the normalization.

/** Second-granularity interval ids → (bucket seconds, lookback days).
 *  Served by the backend's REST second aggregates. Lookback stays
 *  tight: a single RTH session of 1-second bars is ~23,400 points, comfortably
 *  under the API's 50k cap. */
export const SECOND_INTERVALS: Record<string, { mult: number; days: number }> = {
  "1S": { mult: 1, days: 1 },
  "5S": { mult: 5, days: 1 },
  "10S": { mult: 10, days: 2 },
  "15S": { mult: 15, days: 2 },
  "30S": { mult: 30, days: 3 },
  "45S": { mult: 45, days: 3 },
};

/** Intraday interval ids → (lookback days, bucket minutes). Served by
 *  the backend's minute aggregates (server-side bucketing). */
const INTRADAY_INTERVALS: Record<string, { days: number; mins: number }> = {
  "1": { days: 5, mins: 1 },
  "5": { days: 10, mins: 5 },
  "15": { days: 30, mins: 15 },
  "30": { days: 60, mins: 30 },
  "60": { days: 90, mins: 60 },
  "120": { days: 180, mins: 120 },
  "240": { days: 252, mins: 240 },
};

/** Daily-or-coarser intervals → (lookback trading days, optional client
 *  aggregation, initial view window). `1W`/`1M` (and every other N-day, N-week
 *  or N-month id, see {@link dailyConfig}) fetch daily bars and aggregate them
 *  client-side (the backend serves only daily + minute).
 *
 *  The whole available daily history is loaded up-front (the backend clamps the
 *  request to the key's probed history floor and puts the archived sessions
 *  older than it in front, see {@link DAILY_ARCHIVE_START}), so the full series
 *  is in memory and scrolling back is instant — never a network round-trip.
 *  30 years of sessions: more than the backend calendar reaches. `view` is how
 *  many of the most-recent *display* bars to frame on load (null → fit all):
 *  `1D` opens on ~1 year with the rest preloaded behind it. */
const DAILY_FULL_DAYS = 7560;
/** First session of the daily archive (ISO date). A daily series that starts
 *  there is cut by the archive, not by the symbol's listing. */
export const DAILY_ARCHIVE_START = "2003-09-10";
type DailyConfig = { days: number; aggregate?: AggregatePeriod; view: number | null };
const DAILY_INTERVALS: Record<string, DailyConfig> = {
  "1D": { days: DAILY_FULL_DAYS, view: 252 },
  "1W": { days: DAILY_FULL_DAYS, aggregate: { unit: "week", n: 1 }, view: null },
  "1M": { days: DAILY_FULL_DAYS, aggregate: { unit: "month", n: 1 }, view: null },
};

/** Largest multiplier of each custom-interval type (the reference app's
 *  "Add custom interval" limits). */
const MAX_MULTIPLIER = { minute: 1440, day: 365, week: 52, month: 12 } as const;

/** Minute-family interval of any id: the table entry, or a custom N-minute
 *  id (hours are ids in minutes: "180" = 3H) whose lookback is the one of the
 *  largest table size at or under N. Null for other ids. */
export function minuteConfig(resolution: string): { days: number; mins: number } | null {
  const known = INTRADAY_INTERVALS[resolution];
  if (known) return known;
  const iv = intervalKind(resolution);
  if (iv?.kind !== "minute" || iv.count > MAX_MULTIPLIER.minute) return null;
  const mins = iv.count;
  let days = INTRADAY_INTERVALS["1"].days;
  for (const iv of Object.values(INTRADAY_INTERVALS)) if (iv.mins <= mins) days = iv.days;
  return { days, mins };
}

/** Daily-family interval of any id: the table entry, or a custom "ND" / "NW"
 *  / "NM" id built from daily bars. Null for other ids. */
export function dailyFamily(resolution: string): DailyConfig | null {
  const known = DAILY_INTERVALS[resolution];
  if (known) return known;
  const iv = intervalKind(resolution);
  if (!iv || (iv.kind !== "day" && iv.kind !== "week" && iv.kind !== "month") || iv.count > MAX_MULTIPLIER[iv.kind]) return null;
  return { days: DAILY_FULL_DAYS, aggregate: { unit: iv.kind, n: iv.count }, view: null };
}

export function dailyConfig(resolution: string): DailyConfig {
  return dailyFamily(resolution) ?? { days: DAILY_FULL_DAYS, view: 252 };
}

/** Number of most-recent display bars to frame on the initial daily load, or
 *  null to fit the whole loaded series. */
export function initialViewBars(resolution: string): number | null {
  return dailyConfig(resolution).view;
}

/** Trading days of one history page of a resolution (what getBarsBefore loads
 *  without `spanDays`). */
export function historyPageDays(resolution: string): number {
  return SECOND_INTERVALS[resolution]?.days ?? minuteConfig(resolution)?.days ?? dailyConfig(resolution).days;
}

/** Seconds of trading in one page of a data plugin's seconds bars: its broker may give little of them at a time
 *  (#473: half an hour of 1S, an hour of 5S, four hours of 10S), so a page is short and a longer span is answered by its
 *  newest bars only. A minute less than that, so one answer holds the first bar of the page and the one before. */
const PLUGIN_SECONDS_PAGE: Record<string, number> = { "1S": 29 * 60, "5S": 59 * 60 };
const PLUGIN_SECONDS_PAGE_MAX = 239 * 60;

/** Seconds of trading in one page of `resolution` for a symbol whose source answers short pages; null for the
 *  others, which answer the whole span asked. */
export function shortPageSecs(symbol: string | null | undefined, resolution: string): number | null {
  if (!isSecondResolution(resolution) || pluginIntervals(symbol) === null) return null;
  return PLUGIN_SECONDS_PAGE[resolution] ?? PLUGIN_SECONDS_PAGE_MAX;
}

/** True when this resolution is served as second-granularity REST aggregates. */
export function isSecondResolution(resolution: string): boolean {
  return resolution in SECOND_INTERVALS;
}

/** True when this resolution is served as intraday minute aggregates (the only
 *  family that takes live per-minute bar updates — see {@link bucketLiveTick}). */
export function isIntradayResolution(resolution: string): boolean {
  return minuteConfig(resolution) !== null;
}

/** The single source of truth for what the feed can actually serve: a
 *  second-table id, any N-minute id (N ≤ 1440), or any daily-family id
 *  (N ≤ 365 days, 52 weeks, 12 months) AND served by the active provider (its
 *  reported capabilities — see ./providers/capabilities). This is our
 *  `onReady.supported_resolutions` equivalent: the interval picker gates on it
 *  (so unservable intervals aren't selectable) and {@link getBars} validates
 *  against it (so an unknown id errors instead of silently falling back to
 *  daily bars). Ticks and ranges are not served. Reactive: reads the
 *  capabilities signal. */
export function isSupportedResolution(resolution: string): boolean {
  const second = SECOND_INTERVALS[resolution];
  if (second) return providerServes("second", second.mult);
  const intra = minuteConfig(resolution);
  // A size the provider does not serve, or whose buckets straddle the session
  // open, is rebuilt from a finer served base (see sessionBaseMinutes); 1 is
  // the finest.
  if (intra) return servedMinutes().some((m) => intra.mins % m === 0);
  const daily = dailyFamily(resolution);
  if (daily) return providerServes(daily.aggregate ? "weekMonth" : "day");
  return false;
}

/** Minute bar sizes the provider serves. */
function servedMinutes(): number[] {
  return providerCapabilities()?.resolutions.minutes ?? Object.values(INTRADAY_INTERVALS).map((i) => i.mins);
}

/** Largest of the provider's minute bar sizes taken as it comes. Its larger bars are not on the session's grid:
 *  two-hour bars start on even UTC hours (03:00 and 05:00 New York in winter, for a session that opens at 04:00)
 *  and four-hour bars change grid inside one answer, so they are built from its hours (see sessionBaseMinutes). */
const PROVIDER_GRID_MINUTES = 60;

/** Minute bar sizes served for a symbol and taken as they come: its data plugin's, else the provider's up to
 *  the hour. */
export function symbolMinutes(sessions: SymbolSessions): number[] {
  return sessions.intervals.length ? servedMinuteSizes(sessions.intervals) : servedMinutes().filter((m) => m <= PROVIDER_GRID_MINUTES);
}

/** Whether a symbol whose sessions are `sessions` has bars on `resolution`
 *  as far as its data plugin goes (always for the provider's symbols). */
export function pluginBuilds(sessions: SymbolSessions, resolution: string): boolean {
  return !sessions.intervals.length || builtFromServed(sessions.intervals, resolution);
}

/** Interval ids a symbol's data plugin serves, once its session is known
 *  (reactive); null for the provider's symbols. */
function pluginIntervals(symbol: string | null | undefined): readonly string[] | null {
  const served = symbol ? cachedSymbolSessions(symbol)?.intervals : undefined;
  return served?.length ? served : null;
}

/** Whether a symbol's daily load is its whole history: the app's own data
 *  sends decades at once, a data plugin may send its newest bars only (its
 *  older ones come page by page, #386). */
export function dailyLoadIsWhole(symbol: string | null | undefined): boolean {
  return pluginIntervals(symbol) === null;
}

/** Whether `resolution` is an interval the app can chart for some symbol: a
 *  served one, or ticks (a data plugin's symbols, #376; the app's own on a
 *  real-time session). */
export function isChartableResolution(resolution: string): boolean {
  return isSupportedResolution(resolution) || tickCount(resolution) !== null;
}

/** Whether market data comes real-time on this device (set by ./paid/plan; false until then, and in workers). */
let realtimeData: () => boolean = () => false;
export function setRealtimeData(read: () => boolean): void {
  realtimeData = read;
}

/** How late a symbol's data comes, seconds: the app's own is 15 minutes late unless it comes real-time, a data plugin's
 *  is its source's. */
export function dataDelaySec(symbol: string | null | undefined): number {
  return pluginIntervals(symbol) !== null || realtimeData() ? 0 : 15 * 60;
}

/** Whether a symbol has ticks: its data plugin lists "1T" among its intervals; the app's own symbols while market
 *  data comes real-time (the gateway serves trades to real-time accounts only). True while its session is not known
 *  yet, so a restored tick chart keeps its interval. Reactive: reads the real-time state. */
export function servesTicks(symbol: string | null | undefined): boolean {
  if (!hasLiveData(symbol)) return false;
  const sessions = cachedSymbolSessions(symbol);
  if (!sessions) return true;
  if (sessions.intervals.length === 0) return realtimeData();
  return sessions.intervals.some((i) => i.trim().toUpperCase() === "1T");
}

/** Text of an interval `symbol` has no bars on: tick intervals for a symbol
 *  without ticks; else the ones under its finest bars (an imported series'
 *  finest file, a data plugin's finest served interval), under D for an
 *  economic series. */
export function unsupportedIntervalMessage(symbol: string | null | undefined, resolution?: string): string {
  if (resolution && tickCount(resolution) !== null) return translateWith("Tick-based intervals are not available for {0}.", splitSymbol(symbol ?? "").ticker);
  const finest = isLocalSymbol(symbol) ? (localSeriesMeta(symbol)?.base ?? "1D") : (finestServed(pluginIntervals(symbol) ?? []) ?? "D");
  return translateWith("Intervals less than {0} are not supported for this symbol. Please change the interval to any available one.", finest);
}

/** Whether `symbol` has bars on `resolution`: a served interval, daily or
 *  coarser for an economic series, what a data plugin serves or builds from it. */
export function symbolServesResolution(symbol: string | null | undefined, resolution: string): boolean {
  // An imported series: the intervals its files build (../local-series).
  if (isLocalSymbol(symbol)) return localServesResolution(symbol!, resolution);
  if (tickCount(resolution) !== null) return servesTicks(symbol);
  if (!isSupportedResolution(resolution)) return false;
  // An economic series, a closed listing (daily bars only).
  if (dailyOnly(symbol)) return dailyFamily(resolution) !== null;
  // A data plugin's symbol (served until its session is known, so a restored chart keeps its interval).
  const served = pluginIntervals(symbol);
  return !served || builtFromServed(served, resolution);
}

/** Whether the footprints of `symbol` on `resolution` can be calculated from ticks: the symbol has ticks and the
 *  interval is 1D or lower (reference). */
export function footprintTicksSupported(symbol: string | null | undefined, resolution: string): boolean {
  const iv = parseInterval(resolution);
  if (!iv || tickCount(resolution) !== null) return false;
  if (iv.unit === "week" || iv.unit === "month" || (iv.unit === "day" && iv.count !== 1)) return false;
  return servesTicks(symbol);
}

/** Intervals that may feed a footprint, finest first: seconds, then minutes, then hours (reference: "1 second →
 *  1 minute → 60 minutes" under intraday charts, "1 minute → 60 minutes" under 1D, "60 minutes" above). */
const FOOTPRINT_SECONDS = ["1S", "5S", "10S", "15S", "30S", "45S"];

/** Whether the symbol's own source serves `resolution` as it is (a data plugin lists it; the provider serves it),
 *  so a footprint layer does not rebuild hours from a plugin's minutes. */
function servedAsIs(symbol: string, resolution: string): boolean {
  if (!symbolServesResolution(symbol, resolution)) return false;
  const served = pluginIntervals(symbol);
  if (!served) return true;
  const secs = intervalSeconds(resolution);
  return served.some((s) => tickCount(s) === null && intervalSeconds(s) === secs);
}

/** The intrabar data of a footprint chart, finest first: ticks (tick-based calculation), else the finest seconds
 *  the symbol serves, 1 minute and 60 minutes, each finer than the chart interval and dividing it. Empty: nothing
 *  finer than the chart (the bars draw as candles). */
export function footprintIntervals(symbol: string | null | undefined, resolution: string, tickCalc: boolean): string[] {
  if (!hasLiveData(symbol)) return [];
  if (tickCalc && footprintTicksSupported(symbol, resolution)) return ["1T"];
  const iv = parseInterval(resolution);
  if (!iv || tickCount(resolution) !== null) return [];
  const chartSecs = intervalSeconds(iv);
  if (chartSecs === null) return [];
  const daily = iv.unit === "day" || iv.unit === "week" || iv.unit === "month";
  const finer = (id: string) => {
    const s = intervalSeconds(id)!;
    // Days, weeks and months are not whole multiples of a fixed number of seconds on every exchange: any finer one.
    return s < chartSecs && (daily || chartSecs % s === 0) && servedAsIs(symbol, id);
  };
  const out: string[] = [];
  if (!daily) {
    const sec = FOOTPRINT_SECONDS.find(finer);
    if (sec) out.push(sec);
  }
  if (iv.unit !== "week" && iv.unit !== "month" && finer("1")) out.push("1");
  if (finer("60")) out.push("60");
  return out;
}

/** All served interval ids (second → intraday → daily order). */
export function supportedResolutions(): string[] {
  return [
    ...Object.keys(SECOND_INTERVALS),
    ...Object.keys(INTRADAY_INTERVALS),
    ...Object.keys(DAILY_INTERVALS),
  ].filter(isSupportedResolution);
}

/** Client-side aggregation period applied to the daily series for this
 *  resolution (N days with N > 1, N weeks, N months), or null when the raw
 *  daily bars are shown. */
export function aggregateUnitFor(resolution: string): AggregatePeriod | null {
  return dailyConfig(resolution).aggregate ?? null;
}

/** Tab-title-style interval label for the legend, mirroring the mock's
 *  `tabSuffix`: minutes keep their number, hours show "1H"/"2H"/"4H", and
 *  seconds/day/week/month keep their existing suffix form. */
export function intervalLabel(resolution: string): string {
  if (/^\d+[SsHhTt]$/.test(resolution) || /^1[DWM]$/.test(resolution) || /^\d+[DWM]$/.test(resolution))
    return resolution.toUpperCase();
  const n = Number(resolution);
  if (!Number.isNaN(n)) {
    if (n >= 60 && n % 60 === 0) return `${n / 60}H`;
    return resolution; // raw minute count, e.g. "5", "15"
  }
  return resolution;
}

/** True when the resolution carries intraday precision (no D/W/M suffix) — used
 *  to decide whether the time axis shows a clock component. Distinct from
 *  {@link isIntradayResolution}, which tests minute-aggregate table membership. */
export function isIntradayInterval(resolution: string): boolean {
  return !/[DWM]$/.test(resolution.toUpperCase());
}
